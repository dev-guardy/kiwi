/**
 * People's control over the AI editors (compile/proposals.ts, compile/approve.ts, pause.ts):
 * review before publishing, approving and turning down, locking a page, pausing the agents.
 *
 * The rules are pure functions and always run. The rest runs the real writer against a
 * database of its own (helpers/testdb.ts) with the stub model of the end-to-end run, so that
 * "no model call" is counted, not assumed; it is skipped when no PostgreSQL answers.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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

const { effectiveMode, fingerprint, mergeReasons, HELD_MAX } = await import('../src/compile/proposals.ts');
const { runnableKinds } = await import('../src/pause.ts');
const { isStale } = await import('../src/compile/approve.ts');
const { changedHunks, claimChange, claimsOf, compose, hunksOf } = await import('../src/compile/change.ts');

afterAll(async () => {
  await model.close();
  await search.close();
});

describe('what a proposal changes', () => {
  const page = {
    title: '점검',
    summary: '점검을 정한다.[@s1]',
    body: '## 점검\n\n점검관은 분기마다 점검한다.[@s1]\n\n## 보고\n\n결과는 5일 이내에 보고한다.[@s2]',
  };

  it('is cut into hunks a person can take or leave, and put together from the stored texts', () => {
    const next = {
      ...page,
      body: '## 점검\n\n점검관은 매월 점검한다.[@s3]\n\n## 보고\n\n결과는 5일 이내에 보고한다.[@s2]\n\n결과는 문서로 남긴다.[@s2]',
    };
    const hunks = hunksOf(page, next);
    const changed = changedHunks(hunks);
    expect(changed).toHaveLength(2);
    expect(hunks.filter((h) => h.kind === 'change').map((h) => [h.before, h.after])).toEqual([
      ['점검관은 분기마다 점검한다.[@s1]', '점검관은 매월 점검한다.[@s3]'],
      ['', '\n결과는 문서로 남긴다.[@s2]'],
    ]);
    expect(compose(hunks, new Set(changed)).body).toBe(next.body);
    expect(compose(hunks, new Set()).body).toBe(page.body);
    expect(compose(hunks, new Set([changed[1]!])).body).toBe(`${page.body}\n\n결과는 문서로 남긴다.[@s2]`);
    // A page not written yet: everything is new.
    expect(
      hunksOf(null, next)
        .filter((h) => h.kind === 'change')
        .map((h) => h.part),
    ).toEqual(['title', 'summary', 'body']);
  });

  it('is read as claims: sentences, each with the passages it cites', () => {
    expect(
      claimsOf({
        summary: '',
        body: '- 점검관은 분기마다 점검한다. 결과는 보고한다.[@s1] 기록은 3년 둔다.[@s2]\n## 제목\n| 구분 | 내용 |\n|---|---|\n| 보고 기한 | 5일 이내 |',
      }),
    ).toEqual([
      { key: expect.any(String), text: '점검관은 분기마다 점검한다.', cites: ['s1'] },
      { key: expect.any(String), text: '결과는 보고한다.', cites: ['s1'] },
      { key: expect.any(String), text: '기록은 3년 둔다.', cites: ['s2'] },
      // A table's header is a label; a row that says something is a claim.
      { key: expect.any(String), text: '보고 기한 · 5일 이내', cites: [] },
    ]);
  });

  it('counts a claim moved, re-cited or re-spaced as neither added nor removed', () => {
    const moved = {
      summary: '점검을 정한다.[@s9]',
      body: '## 보고\n\n결과는  5일 이내에 보고한다[@s7]\n\n## 점검\n\n점검관은 분기마다 점검한다.[@s1]',
    };
    expect(claimChange(page, moved)).toEqual({ added: [], removed: [] });
    const changed = claimChange(page, { ...page, body: page.body.replace('5일', '7일') });
    expect(changed.added.map((c) => c.text)).toEqual(['결과는 7일 이내에 보고한다.']);
    expect(changed.removed.map((c) => c.text)).toEqual(['결과는 5일 이내에 보고한다.']);
  });
});

describe('which mode a page is in', () => {
  it('is the page’s own when it has one, whatever the wiki and its collections say', () => {
    expect(effectiveMode('locked', ['review'], 'auto')).toEqual({ mode: 'locked', from: 'page' });
    expect(effectiveMode('auto', ['review'], 'review')).toEqual({ mode: 'auto', from: 'page' });
  });

  it('is the strictest of its collections, each standing for the wiki when it says nothing', () => {
    expect(effectiveMode(null, ['auto', 'review'], 'auto')).toEqual({ mode: 'review', from: 'collection' });
    expect(effectiveMode(null, [null, 'auto'], 'review')).toEqual({ mode: 'review', from: 'global' });
    expect(effectiveMode(null, [null], 'auto')).toEqual({ mode: 'auto', from: 'global' });
    expect(effectiveMode(null, ['auto'], 'review')).toEqual({ mode: 'auto', from: 'collection' });
  });

  it('is the wiki’s for a page written from nothing yet', () => {
    expect(effectiveMode(undefined, [], 'review')).toEqual({ mode: 'review', from: 'global' });
  });
});

describe('telling proposals apart', () => {
  it('does not see the ids of amendment marks, which are new at every writing', () => {
    const a = { title: '규정', summary: '요약 [@s1]', body: '- 매월 점검한다.{{개정:am_aaa111}} [@s2]' };
    const b = { ...a, body: '- 매월 점검한다.{{개정:am_bbb222}} [@s2]' };
    expect(fingerprint(a)).toBe(fingerprint(b));
  });

  it('sees every other difference: a word, a citation, the kind of mark', () => {
    const a = { title: '규정', summary: '요약 [@s1]', body: '- 매월 점검한다.{{개정:am_a}} [@s2]' };
    expect(fingerprint({ ...a, body: '- 매주 점검한다.{{개정:am_a}} [@s2]' })).not.toBe(fingerprint(a));
    expect(fingerprint({ ...a, body: '- 매월 점검한다.{{개정:am_a}} [@s3]' })).not.toBe(fingerprint(a));
    expect(fingerprint({ ...a, body: '- 매월 점검한다.{{신설:am_a}} [@s2]' })).not.toBe(fingerprint(a));
  });
});

describe('reasons kept on a locked page', () => {
  it('are not repeated, whenever they were given', () => {
    const r = { type: 'modified', from: 's1', to: 's2', version_id: 'v2' };
    const kept = mergeReasons(
      [{ ...r, at: '2026-01-01' }],
      [{ version_id: 'v2', to: 's2', from: 's1', type: 'modified', at: '2026-02-01' }, { type: 'instruction' }],
    );
    expect(kept).toEqual([{ ...r, at: '2026-01-01' }, { type: 'instruction' }]);
  });

  it('are kept up to a limit, the earliest first', () => {
    const many = Array.from({ length: HELD_MAX + 30 }, (_, i) => ({ type: 'mention', document_id: `d${i}`, count: 1 }));
    const kept = mergeReasons([], many);
    expect(kept).toHaveLength(HELD_MAX);
    expect(kept[0]).toEqual(many[0]);
  });
});

describe('the pause', () => {
  const kinds = ['parse', 'link', 'plan', 'write', 'index_document', 'patrol'];
  it('holds back what calls a model, and nothing else', () => {
    expect(runnableKinds(kinds, { paused: false, writer: true })).toEqual(kinds);
    expect(runnableKinds(kinds, { paused: true, writer: true })).toEqual(['link', 'index_document', 'patrol']);
  });
  it('is not the want of a model: files are read, and only what writes waits', () => {
    expect(runnableKinds(kinds, { paused: false, writer: false })).toEqual([
      'parse',
      'link',
      'index_document',
      'patrol',
    ]);
  });
});

describe('a proposal the page moved on from', () => {
  it('is one written against any revision but the current, or against none when the page now exists', () => {
    expect(isStale({ base_revision_id: 'rev_1' }, 'rev_1')).toBe(false);
    expect(isStale({ base_revision_id: 'rev_1' }, 'rev_2')).toBe(true);
    expect(isStale({ base_revision_id: null }, null)).toBe(false);
    expect(isStale({ base_revision_id: null }, 'rev_1')).toBe(true);
  });
});

describe.skipIf(!db)('people deciding about the AI editors’ work', () => {
  type Sql = typeof import('../src/db.ts').sql;
  let sql: Sql;
  let writeTask: typeof import('../src/compile/write/task.ts').writeTask;
  let storeRevision: typeof import('../src/compile/write/publish.ts').storeRevision;
  let approve: typeof import('../src/compile/approve.ts');
  let proposals: typeof import('../src/compile/proposals.ts');
  let settings: typeof import('../src/settings.ts');
  let pause: typeof import('../src/pause.ts');
  let BAND: typeof import('../src/tasks/schedule.ts').BAND;
  const REVIEWER = { id: 'usr_rev', name: '검토 담당' };
  const ADMIN = { id: 'usr_adm', name: '관리 담당' };

  const task = (payload: Record<string, unknown> = {}, orderedBy: string | null = null) =>
    ({
      id: '1',
      kind: 'write',
      key: 't1',
      payload: { topicId: 't1', ...payload },
      priority: 60,
      attempts: 1,
      max_attempts: 3,
      agent_id: null,
      ordered_by: orderedBy,
    }) as const;
  /** Run the writer on the page, as the worker would, and say how many model calls it made. */
  const write = async (payload: Record<string, unknown> = {}, orderedBy: string | null = null) => {
    const before = model.calls.length;
    const result = (await writeTask({ topicId: 't1', ...payload }, { ...task(payload, orderedBy) })) as {
      variants: Array<Record<string, unknown>>;
    };
    return { variant: result.variants[0] ?? {}, calls: model.calls.length - before };
  };
  /** A clause added to the document's edition in force, and the topic told so. */
  const addClause = async (n: number, text: string) => {
    const id = `s${n}`;
    await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id) values (${id}, 'd1', ${id}, 'article', ${`제${n}조`}, ${text}, 20, 'v1')`;
    await sql`insert into version_segments (version_id, ordinal, segment_id, key, label) values ('v1', ${n}, ${id}, ${`제${n}조`}, ${`제${n}조`})`;
    await sql`insert into topic_evidence (topic_id, segment_id, document_id) values ('t1', ${id}, 'd1')`;
    await dirty([{ type: 'added', to: id, version_id: 'v1' }]);
  };
  const dirty = (reasons: Array<Record<string, unknown>>) =>
    sql`update topics set dirty = true, dirty_reasons = dirty_reasons || ${sql.json(reasons as never)} where id = 't1'`;
  const page = async () =>
    (
      await sql<
        {
          id: string;
          current_revision_id: string;
          seq: number;
          body: string;
          revisions: number;
          ai_held: Array<Record<string, unknown>>;
        }[]
      >`
      select a.id, a.current_revision_id, r.seq, r.body, a.ai_held, (select count(*)::int from revisions x where x.article_id = a.id) as revisions
      from articles a join revisions r on r.id = a.current_revision_id where a.topic_id = 't1'`
    )[0]!;
  const pending = () =>
    sql<
      {
        id: string;
        base_revision_id: string;
        input_hash: string;
        reasons: Array<Record<string, unknown>>;
        sources: unknown;
      }[]
    >`select * from proposals where status = 'pending'`;
  /** The page's current text. */
  const current = async () =>
    (
      await sql<{ id: string; title: string; summary: string; body: string }[]>`
      select r.id, r.title, r.summary, r.body from articles a join revisions r on r.id = a.current_revision_id where a.topic_id = 't1'`
    )[0]!;
  /** A text the agents might propose for the page, against its current revision. */
  const proposal = (text: { summary: string; body: string; title?: string }, inputHash: string) => ({
    topic: { id: 't1', kind: 'section' as const, name: '점검' },
    variant: { variant_key: 'aud_all@0', required_audiences: ['aud_all'], level: 0 },
    title: text.title ?? '점검 내규/점검',
    summary: text.summary,
    body: text.body,
    meta: {},
    evidenceIds: ['s1', 's2'],
    documentIds: ['d1'],
    inputHash,
    changeKind: 'update',
    note: '',
    author: { type: 'agent' as const, id: null, name: null },
    model: 'stub-model',
    stats: {},
    links: [],
    aliases: [],
  });

  beforeAll(async () => {
    const dbModule = await import('../src/db.ts');
    sql = dbModule.sql;
    await assertThrowaway(sql);
    await dbModule.migrate();
    ({ writeTask } = await import('../src/compile/write/task.ts'));
    ({ storeRevision } = await import('../src/compile/write/publish.ts'));
    approve = await import('../src/compile/approve.ts');
    proposals = await import('../src/compile/proposals.ts');
    settings = await import('../src/settings.ts');
    pause = await import('../src/pause.ts');
    ({ BAND } = await import('../src/tasks/schedule.ts'));
    await sql`insert into audiences (id, key, name, principals) values ('aud_all', 'all', 'Everyone', '{all}'), ('aud_hr', 'hr', 'Personnel', '{group:hr}') on conflict do nothing`;
    // The administrator who gives orders: an order reaches the versions of a page its giver may read (compile/write/task.ts).
    await sql`insert into users (id, login, name, password_hash, is_admin) values (${ADMIN.id}, 'adm', ${ADMIN.name}, '-', true)`;
    await sql`insert into collections (id, name, audience_id) values ('col1', '규정', 'aud_all')`;
    await sql`insert into documents (id, collection_id, title, title_norm, audience_id, current_version_id) values ('d1', 'col1', '점검 내규', '점검내규', 'aud_all', 'v1')`;
    await sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq)
              values ('v1', 'd1', 'col1', '점검 내규.txt', 'txt', 100, 'x', 'k', 'linked', 1)`;
    await sql`insert into topics (id, kind, document_id, name, name_norm, dirty) values ('t1', 'section', 'd1', '점검', '점검', true)`;
    await addClause(1, '보안점검관은 분기마다 1회 사무실을 점검한다.');
    await addClause(2, '점검 결과는 5일 이내에 보고한다.');
    // The page as the agents first wrote it, published at once: the wiki publishes unless told otherwise.
    const first = await write();
    expect(first.variant.seq).toBe(1);
  });

  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
  });

  beforeEach(async () => {
    await settings.setSetting(settings.AI_PUBLISH_KEY, 'review', null);
    await pause.setPause(false, { id: null, name: null });
    await sql`delete from tasks`;
  });

  it('in review mode, keeps what the writer wrote as a proposal and leaves the page as it is', async () => {
    const before = await page();
    await addClause(3, '점검표는 행정반에 3년간 보관한다.');
    const run = await write();
    expect(run.variant.outcome).toBe('proposed');
    expect(run.calls).toBeGreaterThan(0);
    const after = await page();
    expect(after.current_revision_id).toBe(before.current_revision_id);
    expect(after.revisions).toBe(before.revisions);
    const [p] = await pending();
    expect(p!.base_revision_id).toBe(before.current_revision_id);
    expect(p!.reasons).toEqual([{ type: 'added', to: 's3', version_id: 'v1' }]);
    expect(p!.sources).toEqual([{ document_id: 'd1', version_id: 'v1' }]);

    // The same inputs again: nothing is written, nothing is asked of a model.
    await dirty([{ type: 'added', to: 's3', version_id: 'v1' }]);
    const again = await write();
    expect(again.variant.skipped).toBe('proposed already');
    expect(again.calls).toBe(0);
    expect(await pending()).toHaveLength(1);
  });

  it('publishes a proposal a person approves, in the agent’s name, with who approved it', async () => {
    const [p] = await pending();
    const done = await approve.approveProposal(p!.id, REVIEWER);
    expect(done).toMatchObject({ ok: true, seq: 2 });
    const now = await page();
    expect(now.seq).toBe(2);
    expect(now.body).toContain('3년간 보관한다');
    const [rev] = await sql<
      { author_type: string; meta: { approved?: { by_name: string; proposal_id: string } }; cites: number }[]
    >`
      select r.author_type, r.meta, (select count(*)::int from citations c where c.revision_id = r.id) as cites from revisions r where r.id = ${now.current_revision_id}`;
    expect(rev!.author_type).toBe('agent');
    expect(rev!.meta.approved).toMatchObject({ by_name: REVIEWER.name, proposal_id: p!.id });
    expect(rev!.cites).toBeGreaterThan(0);
    expect(await sql`select status, revision_id from proposals where id = ${p!.id}`).toEqual([
      { status: 'approved', revision_id: now.current_revision_id },
    ]);
    // Approved twice, published once.
    expect(await approve.approveProposal(p!.id, REVIEWER)).toEqual({ ok: false, why: 'decided' });
    // The writer knows these inputs now: nothing to do.
    await dirty([{ type: 'added', to: 's3', version_id: 'v1' }]);
    expect((await write()).calls).toBe(0);
  });

  it('remembers a proposal turned down: the same inputs are not written up again, and the reason reaches the writer', async () => {
    await addClause(4, '점검관은 점검표를 매월 부대장에게 제출한다.');
    const run = await write();
    expect(run.variant.outcome).toBe('proposed');
    const [p] = await pending();
    const reason = '제4조는 아직 시행 전이라 반영하지 않는다';
    expect(await approve.rejectProposal(p!.id, REVIEWER, reason)).toEqual({ ok: true });

    await dirty([{ type: 'added', to: 's4', version_id: 'v1' }]);
    const again = await write();
    expect(again.variant.skipped).toBe('rejected before');
    expect(again.calls).toBe(0);
    expect(await pending()).toHaveLength(0);

    // The same text, however it came about, is not kept a second time.
    const [full] = await sql<
      {
        title: string;
        summary: string;
        body: string;
        topic_id: string;
        variant_key: string;
        base_revision_id: string;
      }[]
    >`select * from proposals where id = ${p!.id}`;
    const draft = {
      topic: { id: 't1', kind: 'section' as const, name: '점검' },
      variant: { variant_key: full!.variant_key, required_audiences: ['aud_all'], level: 0 },
      title: full!.title,
      summary: full!.summary,
      body: full!.body.replace(/(\{\{(?:개정|신설|삭제)):[a-z0-9_]+\}\}/g, '$1:am_other}}'),
      meta: {},
      evidenceIds: [],
      documentIds: ['d1'],
      inputHash: 'another-way-to-the-same-text',
      changeKind: 'update',
      note: '',
      author: { type: 'agent' as const, id: null, name: null },
      model: 'stub-model',
      stats: {},
      links: [],
      aliases: [],
    };
    expect(
      await proposals.propose({
        draft,
        articleId: (await page()).id,
        baseRevisionId: full!.base_revision_id,
        reasons: [],
      }),
    ).toEqual({ id: p!.id, outcome: 'rejected before' });
    expect((await sql`select count(*)::int as n from proposals`)[0]!.n).toBe(2);
    expect(await proposals.knownProposal('t1', full!.variant_key, 'another-way-to-the-same-text', null)).toMatchObject({
      id: p!.id,
      status: 'rejected',
    });

    // An order from an account that is no longer here reaches no version of the page: nothing is written.
    expect(await write({ force: true }, 'usr_gone')).toMatchObject({
      calls: 0,
      variant: { skipped: 'rejected before' },
    });
    // An administrator who orders the page written anyway gets it written, and the writer is told why the last one was turned down.
    const requests = model.requests.length;
    const ordered = await write({ force: true }, ADMIN.id);
    expect(ordered.calls).toBeGreaterThan(0);
    expect(model.requests.slice(requests).some((r) => r.user.includes(reason))).toBe(true);
    await sql`update proposals set status = 'superseded' where status = 'pending'`;
  });

  it('writes nothing for a locked page, keeps why it would have, and gives it all back when unlocked', async () => {
    const art = (await page()).id;
    await addClause(5, '점검관은 점검 전에 부대장의 승인을 받는다.');
    const pendingBefore = await write();
    expect(pendingBefore.variant.outcome).toBe('proposed');
    // Locking sets aside what waits for review, and keeps its reasons.
    await approve.setPageMode(art, 'locked', ADMIN);
    expect(await pending()).toHaveLength(0);
    expect((await page()).ai_held).toEqual([{ type: 'added', to: 's5', version_id: 'v1' }]);

    const before = await page();
    await addClause(6, '점검 결과는 전자 문서로 남긴다.');
    const run = await write();
    expect(run.variant).toMatchObject({ skipped: 'locked', held: 2 });
    expect(run.calls).toBe(0);
    const after = await page();
    expect(after.revisions).toBe(before.revisions);
    expect(after.ai_held.map((r) => r.to)).toEqual(['s5', 's6']);

    // People may still edit a locked page.
    const human = await storeRevision({
      topic: { id: 't1', kind: 'section', name: '점검' },
      variant: { variant_key: 'aud_all@0', required_audiences: ['aud_all'], level: 0 },
      title: '점검 내규/점검',
      summary: '사람이 고친 요약이다.',
      body: after.body,
      meta: {},
      evidenceIds: [],
      documentIds: ['d1'],
      inputHash: 'kept',
      changeKind: 'edit',
      note: '',
      author: { type: 'user', id: REVIEWER.id, name: REVIEWER.name },
      model: null,
      stats: {},
      links: [],
      aliases: [],
      ifCurrent: after.current_revision_id,
    });
    expect(human).not.toBeNull();

    const unlocked = await approve.setPageMode(art, null, ADMIN);
    expect(unlocked).toEqual({ ok: true, released: 2 });
    expect((await page()).ai_held).toEqual([]);
    const [topic] = await sql<
      { dirty: boolean; dirty_reasons: Array<Record<string, unknown>> }[]
    >`select dirty, dirty_reasons from topics where id = 't1'`;
    expect(topic!.dirty).toBe(true);
    expect(topic!.dirty_reasons).toEqual(
      expect.arrayContaining([
        { type: 'added', to: 's5', version_id: 'v1' },
        { type: 'added', to: 's6', version_id: 'v1' },
      ]),
    );
    // Queued with the corrections: a person is waiting for it.
    expect(await sql`select kind, key, priority from tasks where status = 'queued'`).toEqual([
      { kind: 'write', key: 't1', priority: BAND.correct },
    ]);
  });

  it('refuses to approve a proposal the page moved on from, so a person’s edit is never written over', async () => {
    await sql`delete from tasks`;
    const run = await write();
    expect(run.variant.outcome).toBe('proposed');
    const [p] = await pending();
    const now = await page();
    // Meanwhile a person edits the page.
    const edit = await storeRevision({
      topic: { id: 't1', kind: 'section', name: '점검' },
      variant: { variant_key: 'aud_all@0', required_audiences: ['aud_all'], level: 0 },
      title: '점검 내규/점검',
      summary: '사람이 다시 고친 요약이다.',
      body: `${now.body}\n\n사람이 덧붙인 문단이다.`,
      meta: {},
      evidenceIds: [],
      documentIds: ['d1'],
      inputHash: 'kept',
      changeKind: 'edit',
      note: '',
      author: { type: 'user', id: REVIEWER.id, name: REVIEWER.name },
      model: null,
      stats: {},
      links: [],
      aliases: [],
      ifCurrent: now.current_revision_id,
    });
    expect(await approve.approveProposal(p!.id, REVIEWER)).toEqual({ ok: false, why: 'stale' });
    const kept = await page();
    expect(kept.current_revision_id).toBe(edit!.revisionId);
    expect(kept.body).toContain('사람이 덧붙인 문단이다.');
    expect(await sql`select status from proposals where id = ${p!.id}`).toEqual([{ status: 'pending' }]);

    // Written again for the page as it is now: what it answered goes back to the writer.
    expect(await approve.redoProposal(p!.id)).toEqual({ ok: true });
    expect(await sql`select status from proposals where id = ${p!.id}`).toEqual([{ status: 'outdated' }]);
    expect(await sql`select kind, key from tasks where status = 'queued'`).toEqual([{ kind: 'write', key: 't1' }]);
  });

  it('while paused, starts no work that calls a model, finishes nothing half-way, and picks it up when resumed', async () => {
    const { Worker, enqueue } = await import('../src/tasks/queue.ts');
    await sql`delete from tasks`;
    const ran: string[] = [];
    const worker = () =>
      new Worker(2)
        .on('write', async (_p, t) => void ran.push(`write:${t.key}`))
        .on('link', async (_p, t) => void ran.push(`link:${t.key}`));
    await pause.setPause(true, ADMIN, '모델 점검 중');
    await enqueue('write', 'tw', {}, { priority: BAND.order });
    await enqueue('link', 'vl', {}, { priority: 22 });
    await worker().drain(300);
    expect(ran).toEqual(['link:vl']);
    expect(await sql`select kind, status, attempts from tasks where kind = 'write'`).toEqual([
      { kind: 'write', status: 'queued', attempts: 0 },
    ]);

    // A page already being written when the pause came stops before its model calls, and loses no attempt.
    await addClause(7, '점검 일정은 분기 초에 알린다.');
    const before = model.calls.length;
    await expect(writeTask({ topicId: 't1' }, task())).rejects.toBeInstanceOf(pause.Paused);
    expect(model.calls.length).toBe(before);

    await pause.setPause(false, ADMIN);
    await worker().drain(300);
    expect(ran).toEqual(['link:vl', 'write:tw']);
  });

  it('publishes part of a proposal: the changes taken, and the rest of the page as it was', async () => {
    await sql`update proposals set status = 'superseded' where status = 'pending'`;
    const now = await current();
    const draft = proposal(
      {
        summary: now.summary,
        body: `점검의 목적은 보안 사고 예방이다.[@s1]\n\n${now.body}\n\n점검 결과는 부대장에게 따로 알린다.[@s2]`,
      },
      'partial-1',
    );
    const made = await proposals.propose({ draft, articleId: (await page()).id, baseRevisionId: now.id, reasons: [] });
    expect(made.outcome).toBe('proposed');
    const changed = changedHunks(hunksOf(now, draft));
    expect(changed).toHaveLength(2);
    // Nothing chosen, or only what did not change: nothing to publish.
    expect(await approve.approveProposal(made.id, REVIEWER, [])).toEqual({ ok: false, why: 'nothing_taken' });
    expect(await approve.approveProposal(made.id, REVIEWER, [0])).toEqual({ ok: false, why: 'nothing_taken' });

    const done = await approve.approveProposal(made.id, REVIEWER, [changed[1]!]);
    expect(done).toMatchObject({ ok: true, partial: true });
    const after = await current();
    expect(after.body).toBe(`${now.body}\n\n점검 결과는 부대장에게 따로 알린다.[@s2]`);
    const [rev] = await sql<{ meta: { approved?: { partial?: unknown } }; cites: string[] }[]>`
      select r.meta, array(select c.segment_id from citations c where c.revision_id = r.id) as cites from revisions r where r.id = ${after.id}`;
    expect(rev!.meta.approved?.partial).toEqual({ taken: 1, of: 2 });
    expect(rev!.cites).toContain('s2');
  });

  it('knows a change it was told no to when it comes back in other words, and tells the writer the claims', async () => {
    await sql`update proposals set status = 'superseded' where status = 'pending'`;
    const now = await current();
    const art = (await page()).id;
    const adding = (line: string, hash: string) =>
      proposals.propose({
        draft: proposal({ summary: now.summary, body: `${now.body}\n\n${line}` }, hash),
        articleId: art,
        baseRevisionId: now.id,
        reasons: [],
      });
    const first = await adding('점검관은 점검 결과를 게시판에 공지한다.[@s2]', 'similar-1');
    expect(first.outcome).toBe('proposed');
    expect(await approve.rejectProposal(first.id, REVIEWER, '', 'unsupported')).toEqual({ ok: true });
    const [kept] = await sql<
      { stats: { rejected: { code: string; added: Array<{ text: string }>; removed: unknown[] } } }[]
    >`select stats from proposals where id = ${first.id}`;
    expect(kept!.stats.rejected).toMatchObject({
      code: 'unsupported',
      added: [{ text: '점검관은 점검 결과를 게시판에 공지한다.' }],
      removed: [],
    });

    // The same claim, spaced and cited otherwise: the same change. Its inputs are remembered, so they cost no model call next time.
    const again = await adding('점검관은  점검 결과를 게시판에 공지한다 [@s1]', 'similar-2');
    expect(again).toEqual({ id: first.id, outcome: 'similar to rejected' });
    expect(await proposals.knownProposal('t1', 'aud_all@0', 'similar-2', null)).toMatchObject({
      id: first.id,
      status: 'rejected',
    });
    // With a claim nobody turned down, it is a new change, and is proposed.
    const more = await adding(
      '점검관은 점검 결과를 게시판에 공지한다.[@s2] 공지는 일주일간 게시한다.[@s2]',
      'similar-3',
    );
    expect(more.outcome).toBe('proposed');

    const notes = await proposals.rejectionNotes('t1', 'aud_all@0');
    expect(
      notes.some((n) => n.includes('근거가 부족함') && n.includes('점검관은 점검 결과를 게시판에 공지한다.')),
    ).toBe(true);
    await sql`update proposals set status = 'superseded' where status = 'pending'`;
  });

  it('refuses, just before publishing, a proposal that newly cites a passage its source no longer has', async () => {
    await sql`update proposals set status = 'superseded' where status = 'pending'`;
    // A clause of the edition in force when the proposal is written…
    await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id) values ('s30', 'd1', 's30', 'article', '제30조', '점검은 생략할 수 있다.', 20, 'v1')`;
    await sql`insert into version_segments (version_id, ordinal, segment_id, key, label) values ('v1', 30, 's30', '제30조', '제30조')`;
    const now = await current();
    const draft = {
      ...proposal(
        { summary: now.summary, body: `${now.body}\n\n제30조에 따르면 점검은 생략할 수 있다.[@s30]` },
        'gone-1',
      ),
      evidenceIds: ['s1', 's2', 's30'],
    };
    const made = await proposals.propose({ draft, articleId: (await page()).id, baseRevisionId: now.id, reasons: [] });
    // …and a new edition without it, arrived before anyone approved.
    await sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq)
              values ('v1b', 'd1', 'col1', '점검 내규.txt', 'txt', 100, 'v1b', 'k1b', 'linked', 2)`;
    await sql`insert into version_segments (version_id, ordinal, segment_id, key, label) select 'v1b', ordinal, segment_id, key, label from version_segments where version_id = 'v1' and segment_id <> 's30'`;
    await sql`update documents set current_version_id = 'v1b' where id = 'd1'`;
    expect(await approve.approveProposal(made.id, REVIEWER)).toEqual({ ok: false, why: 'evidence_changed' });
    expect((await current()).id).toBe(now.id);
    await sql`update documents set current_version_id = 'v1' where id = 'd1'`;
    // A passage not in force, cited on purpose (a clause before its amendment) while its source has not moved on, stands.
    expect(
      await approve.evidenceStands({ summary: '', body: '개정 전에는 분기마다 점검했다.[@s30]' }, null, [
        { document_id: 'd1', version_id: 'v1' },
      ]),
    ).toBe(true);
    await sql`delete from version_segments where version_id = 'v1' and segment_id = 's30'`;
    expect(
      await approve.evidenceStands({ summary: '', body: '개정 전에는 분기마다 점검했다.[@s30]' }, null, [
        { document_id: 'd1', version_id: 'v1' },
      ]),
    ).toBe(true);
    // The same passage, its source amended since the proposal was written: refused.
    expect(
      await approve.evidenceStands({ summary: '', body: '개정 전에는 분기마다 점검했다.[@s30]' }, null, [
        { document_id: 'd1', version_id: 'v0' },
      ]),
    ).toBe(false);
    // Put aside to decide later, and taken up again.
    expect(await approve.holdProposal(made.id, REVIEWER, '담당 부서 확인 중')).toEqual({ ok: true });
    expect(
      (
        await sql<
          { hold: { note: string; by_name: string } }[]
        >`select stats->'hold' as hold from proposals where id = ${made.id}`
      )[0]!.hold,
    ).toMatchObject({ note: '담당 부서 확인 중', by_name: REVIEWER.name });
    expect(await approve.holdProposal(made.id, REVIEWER, null)).toEqual({ ok: true });
    expect((await sql`select stats ? 'hold' as held from proposals where id = ${made.id}`)[0]!.held).toBe(false);
    await sql`update proposals set status = 'superseded' where status = 'pending'`;
  });

  it('remembers a revision a person undid: its inputs are not written up again, and its claims come back only to a person', async () => {
    const art = (await page()).id;
    const now = await current();
    const was = (await sql<{ seq: number }[]>`select seq from revisions where id = ${now.id}`)[0]!.seq;
    const agentRev = (await storeRevision({
      ...proposal(
        { summary: now.summary, body: `${now.body}\n\n점검관은 점검이 끝나면 사진을 남긴다.[@s2]` },
        'undo-1',
      ),
      ifCurrent: now.id,
    }))!;
    // A person restores the revision before it.
    await storeRevision({
      ...proposal({ summary: now.summary, body: now.body }, 'undo-1'),
      changeKind: 'revert',
      author: { type: 'user', id: REVIEWER.id, name: REVIEWER.name },
      model: null,
      ifCurrent: agentRev.revisionId,
    });
    const kept = await approve.rememberUndone({
      articleId: art,
      undoneId: agentRev.revisionId,
      restoredSeq: was,
      by: REVIEWER,
      reason: '사진 규정은 없다',
    });
    expect(kept).toMatch(/^prp_/);
    expect(await proposals.knownProposal('t1', 'aud_all@0', 'undo-1', null)).toMatchObject({
      id: kept,
      status: 'rejected',
    });
    const { claimChange: change } = await import('../src/compile/change.ts');
    const back = change(now, {
      summary: now.summary,
      body: `${now.body}\n\n점검관은 점검이 끝나면 사진을 남긴다.[@s1]`,
    });
    expect(await proposals.repeatsRejected('t1', 'aud_all@0', back)).toBe(true);
    // The history shows the revert as a revert, not a second time as a proposal turned down.
    const { articleHistory } = await import('../src/api/views.ts');
    const history = await articleHistory(
      {
        guest: false,
        userId: ADMIN.id,
        isAdmin: true,
        audiences: ['aud_all', 'aud_hr'],
        clearance: 9,
        name: ADMIN.name,
        login: 'adm',
      } as never,
      art,
    );
    expect(history!.proposals.map((x) => x.id)).not.toContain(kept);
    // A new edition of the source is the condition for a second look.
    await sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq)
              values ('v2', 'd1', 'col1', '점검 내규.txt', 'txt', 100, 'y', 'k2', 'linked', 2)`;
    await sql`update documents set current_version_id = 'v2' where id = 'd1'`;
    expect(await proposals.repeatsRejected('t1', 'aud_all@0', back)).toBe(false);
    await sql`update documents set current_version_id = 'v1' where id = 'd1'`;
  });

  it('on a locked page, asks a person when a passage the page cites is amended, and keeps quiet about anything else', async () => {
    await sql`update proposals set status = 'superseded' where status = 'pending'`;
    await sql`delete from tasks`;
    const art = (await page()).id;
    expect((await current()).body).toContain('[@s1]');
    await approve.setPageMode(art, 'locked', ADMIN);
    // Clause 1 is amended: the page may now say something its source no longer does.
    await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id) values ('s21', 'd1', 's21', 'article', '제1조', '보안점검관은 매월 1회 사무실을 점검한다.', 20, 'v1')`;
    await sql`insert into version_segments (version_id, ordinal, segment_id, key, label) values ('v1', 21, 's21', '제1조-2', '제1조')`;
    await sql`insert into topic_evidence (topic_id, segment_id, document_id) values ('t1', 's21', 'd1')`;
    await dirty([{ type: 'modified', from: 's1', to: 's21', version_id: 'v1' }]);
    const before = await page();
    const run = await write();
    expect(run.variant).toMatchObject({ outcome: 'proposed', locked: true });
    expect(run.calls).toBeGreaterThan(0);
    expect((await page()).current_revision_id).toBe(before.current_revision_id);
    expect((await page()).ai_held).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: 'modified', from: 's1' })]),
    );
    // A person may publish it; the page stays locked against the agents.
    const [p] = await pending();
    expect(await approve.approveProposal(p!.id, REVIEWER)).toMatchObject({ ok: true });
    expect(await sql`select ai_mode from articles where id = ${art}`).toEqual([{ ai_mode: 'locked' }]);

    // News that does not touch what the page says is only kept.
    await addClause(22, '점검표 서식은 별지 제1호에 따른다.');
    const quiet = await write();
    expect(quiet.variant).toMatchObject({ skipped: 'locked' });
    expect(quiet.calls).toBe(0);
    await approve.setPageMode(art, null, ADMIN);
    await sql`delete from tasks`;
  });

  it('sets aside a waiting proposal when its documents get other readers, and asks for it again', async () => {
    await sql`delete from proposals where status = 'pending'`;
    await sql`update topics set dirty = true where id = 't1'`;
    const run = await write();
    expect(run.variant.outcome).toBe('proposed');
    const { rederive } = await import('../src/auth/reaccess.ts');
    await sql.begin(async (tx) => {
      await tx`update documents set audience_id = 'aud_hr' where id = 'd1'`;
      await rederive(tx, ['d1']);
    });
    expect(await pending()).toHaveLength(0);
    const [p] = await sql<
      { status: string; required_audiences: string[] }[]
    >`select status, required_audiences from proposals order by created_at desc limit 1`;
    expect(p).toEqual({ status: 'outdated', required_audiences: ['aud_hr'] });
    const [topic] = await sql<
      { dirty_reasons: Array<{ type: string }> }[]
    >`select dirty_reasons from topics where id = 't1'`;
    expect(topic!.dirty_reasons.map((r) => r.type)).toContain('access');
  });
});
