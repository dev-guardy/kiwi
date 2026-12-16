/**
 * People's work beside the agents': sections locked against automatic editing
 * (compile/section-locks.ts), reverting with a reason the agents remember (compile/approve.ts
 * rememberUndone), maintenance runs kept out of the way of the changes that matter (api/views.ts),
 * and putting an edit together with the page it was written against (web/src/merge3.ts).
 *
 * The rules are pure functions and always run. The rest runs the real writer against a database of
 * its own with the stub model of the end-to-end run; it is skipped when no PostgreSQL answers.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { conflicts, merge1, merge3, resolve } from '../../web/src/merge3.ts';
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

const { headingText, keepSections, putSections, sectionKey, sectionsOf } = await import(
  '../src/compile/section-locks.ts'
);

afterAll(async () => {
  await model.close();
  await search.close();
});

const PAGE = [
  '## 점검 [@s1]',
  '',
  '- 보안점검관은 분기마다 1회 사무실을 점검한다. [@s1]',
  '',
  '### 점검 범위',
  '',
  '- 사무실과 창고를 점검한다. [@s1]',
  '',
  '## 보고',
  '',
  '- 점검 결과는 5일 이내에 보고한다. [@s2]',
].join('\n');

describe('the sections of a page', () => {
  it('are known by the anchor of their heading, as the page links to them', () => {
    expect(headingText('**점검** [@s1] {{개정:am_x}}')).toBe('점검');
    expect(headingText('[[보안 점검|점검]] 절차')).toBe('점검 절차');
    expect(sectionKey('Scope & Limits')).toBe('h-scope-limits');
    expect(sectionsOf(PAGE).map((s) => [s.key, s.level, s.start, s.end])).toEqual([
      ['h-점검', 2, 0, 7],
      ['h-점검-범위', 3, 4, 7],
      ['h-보고', 2, 8, 11],
    ]);
  });

  it('cannot be locked when the same heading appears twice, and fenced code has no headings', () => {
    const twice = sectionsOf('## 목적\n\n가\n\n## 목적\n\n나\n\n```\n## 코드\n```');
    expect(twice.map((s) => [s.key, s.repeated])).toEqual([
      ['h-목적', true],
      ['h-목적', true],
    ]);
  });
});

describe('keeping locked sections', () => {
  const lock = new Set(['h-점검']);

  it('gives a changed locked section its words back, and tells what the writer would have written', () => {
    const next = PAGE.replace('분기마다 1회', '매월 1회').replace('5일 이내', '7일 이내');
    const kept = keepSections(PAGE, next, lock);
    expect(kept.body).toBe(PAGE.replace('5일 이내', '7일 이내'));
    expect(kept.changed).toEqual([
      {
        key: 'h-점검',
        heading: '점검',
        before: PAGE.split('\n').slice(0, 7).join('\n'),
        after: next.split('\n').slice(0, 7).join('\n'),
      },
    ]);
    // What a person is asked about: the page as published, with the writer's words in the locked section.
    expect(putSections(kept.body, kept.changed)).toBe(next);
  });

  it('leaves the text alone when the locked section is as it was', () => {
    const next = PAGE.replace('5일 이내', '7일 이내');
    expect(keepSections(PAGE, next, lock)).toEqual({ body: next, changed: [] });
  });

  it('puts a dropped section back where it stood, after the section before it', () => {
    const next = '## 개요\n\n- 새 개요. [@s3]\n\n## 보고\n\n- 점검 결과는 7일 이내에 보고한다. [@s2]';
    const kept = keepSections(PAGE, next, new Set(['h-보고', 'h-점검-범위']));
    // 보고 changed: back as it was. 점검 범위 dropped, and its parent too: back before the first heading.
    expect(kept.body).toBe(
      [
        '### 점검 범위',
        '',
        '- 사무실과 창고를 점검한다. [@s1]',
        '',
        '## 개요',
        '',
        '- 새 개요. [@s3]',
        '',
        '## 보고',
        '',
        '- 점검 결과는 5일 이내에 보고한다. [@s2]',
      ].join('\n'),
    );
    expect(kept.changed.map((c) => [c.key, c.after === null])).toEqual([
      ['h-점검-범위', true],
      ['h-보고', false],
    ]);
    // Asked about: the writer's text, the dropped section gone again.
    expect(putSections(kept.body, kept.changed)).toBe(next);
  });

  it('keeps a locked inner section whole when only its outer one is locked', () => {
    const next = PAGE.replace('사무실과 창고', '사무실');
    const kept = keepSections(PAGE, next, lock);
    expect(kept.body).toBe(PAGE);
    expect(kept.changed).toHaveLength(1);
  });

  it('passes over a lock whose heading the page no longer has', () => {
    expect(keepSections(PAGE, PAGE.replace('보고', '결과'), new Set(['h-없는-절']))).toEqual({
      body: PAGE.replace('보고', '결과'),
      changed: [],
    });
  });
});

describe('an edit put together with the page it was written against', () => {
  const base = ['가', '나', '다', '라', '마'];

  it('takes what only one side changed, and what both changed alike once', () => {
    const mine = ['가', '나!', '다', '라', '마'];
    const theirs = ['가', '나', '다', '라', '마', '바'];
    const blocks = merge3(base, mine, theirs);
    expect(conflicts(blocks)).toBe(0);
    expect(resolve(blocks, new Map()).lines).toEqual(['가', '나!', '다', '라', '마', '바']);
    expect(resolve(merge3(base, mine, mine), new Map()).lines).toEqual(mine);
  });

  it('marks a place both changed differently, and keeps both sides until a person picks', () => {
    const mine = ['가', '나', '다(내 것)', '라', '마'];
    const theirs = ['가', '나', '다(지금 것)', '라', '마'];
    const blocks = merge3(base, mine, theirs);
    expect(conflicts(blocks)).toBe(1);
    const at = blocks.findIndex((b) => b.kind === 'conflict');
    expect(blocks[at]).toEqual({ kind: 'conflict', base: ['다'], mine: ['다(내 것)'], theirs: ['다(지금 것)'] });
    expect(resolve(blocks, new Map())).toEqual({ lines: mine, open: 1 });
    expect(resolve(blocks, new Map([[at, 'theirs']])).lines).toEqual(theirs);
    expect(resolve(blocks, new Map([[at, 'both']])).lines).toEqual([
      '가',
      '나',
      '다(내 것)',
      '다(지금 것)',
      '라',
      '마',
    ]);
    expect(resolve(blocks, new Map([[at, { text: '다(새로)' }]])).lines).toEqual(['가', '나', '다(새로)', '라', '마']);
  });

  it('treats a line one side deleted and the other changed as a conflict, not a loss', () => {
    const blocks = merge3(base, ['가', '나', '라', '마'], ['가', '나', '다?', '라', '마']);
    expect(blocks.filter((b) => b.kind === 'conflict')).toEqual([
      { kind: 'conflict', base: ['다'], mine: [], theirs: ['다?'] },
    ]);
  });

  it('puts the lead paragraph together as one value', () => {
    expect(merge1('a', 'a', 'b')).toEqual({ kind: 'theirs', base: ['a'], lines: ['b'] });
    expect(merge1('a', 'c', 'a')).toEqual({ kind: 'mine', base: ['a'], lines: ['c'] });
    expect(merge1('a', 'c', 'b').kind).toBe('conflict');
  });
});

describe.skipIf(!db)('locks, reverts and runs against the real writer', () => {
  type Sql = typeof import('../src/db.ts').sql;
  let sql: Sql;
  let writeTask: typeof import('../src/compile/write/task.ts').writeTask;
  let storeRevision: typeof import('../src/compile/write/publish.ts').storeRevision;
  let locks: typeof import('../src/compile/section-locks.ts');
  let approve: typeof import('../src/compile/approve.ts');
  let proposals: typeof import('../src/compile/proposals.ts');
  let views: typeof import('../src/api/views.ts');
  const PERSON = { id: 'usr_ed', name: '편집 담당' };
  const VIEWER = {
    guest: false,
    userId: PERSON.id,
    isAdmin: true,
    audiences: ['aud_all'],
    clearance: 9,
    name: PERSON.name,
    login: 'ed',
  } as never;

  const write = async (payload: Record<string, unknown> = {}) => {
    const result = (await writeTask({ topicId: 't1', ...payload }, {
      id: '1',
      kind: 'write',
      key: 't1',
      payload: { topicId: 't1', ...payload },
      priority: 60,
      attempts: 1,
      max_attempts: 3,
      agent_id: null,
      ordered_by: null,
    } as never)) as {
      variants: Array<Record<string, unknown>>;
    };
    return result.variants[0] ?? {};
  };
  const current = async () =>
    (
      await sql<
        {
          article_id: string;
          id: string;
          seq: number;
          title: string;
          summary: string;
          body: string;
          meta: Record<string, unknown>;
        }[]
      >`
      select a.id as article_id, r.id, r.seq, r.title, r.summary, r.body, r.meta from articles a join revisions r on r.id = a.current_revision_id where a.topic_id = 't1'`
    )[0]!;
  const draftOf = (
    text: { summary: string; body: string; title: string },
    inputHash: string,
    meta: Record<string, unknown> = {},
  ) => ({
    topic: { id: 't1', kind: 'section' as const, name: '점검' },
    variant: { variant_key: 'aud_all@0', required_audiences: ['aud_all'], level: 0 },
    title: text.title,
    summary: text.summary,
    body: text.body,
    meta,
    evidenceIds: ['s1', 's2'],
    documentIds: ['d1'],
    inputHash,
    changeKind: 'update',
    note: '',
    author: { type: 'agent' as const, id: null, name: null },
    model: 'stub-model',
    stats: {},
    links: [] as Array<{ target: string; topicId?: string | null }>,
    aliases: [],
  });

  beforeAll(async () => {
    const dbModule = await import('../src/db.ts');
    sql = dbModule.sql;
    await assertThrowaway(sql);
    await dbModule.migrate();
    ({ writeTask } = await import('../src/compile/write/task.ts'));
    ({ storeRevision } = await import('../src/compile/write/publish.ts'));
    locks = await import('../src/compile/section-locks.ts');
    approve = await import('../src/compile/approve.ts');
    proposals = await import('../src/compile/proposals.ts');
    views = await import('../src/api/views.ts');
    const settings = await import('../src/settings.ts');
    await settings.setSetting(settings.AI_PUBLISH_KEY, 'auto', null);
    await sql`insert into audiences (id, key, name, principals) values ('aud_all', 'all', 'Everyone', '{all}') on conflict do nothing`;
    await sql`insert into users (id, login, name, password_hash) values (${PERSON.id}, 'ed', ${PERSON.name}, 'x')`;
    await sql`insert into collections (id, name, audience_id) values ('col1', '규정', 'aud_all')`;
    await sql`insert into documents (id, collection_id, title, title_norm, audience_id, current_version_id) values ('d1', 'col1', '점검 내규', '점검내규', 'aud_all', 'v1')`;
    await sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq)
              values ('v1', 'd1', 'col1', '점검 내규.txt', 'txt', 100, 'x', 'k', 'linked', 1)`;
    await sql`insert into topics (id, kind, document_id, name, name_norm, dirty) values ('t1', 'section', 'd1', '점검', '점검', true)`;
    for (const [n, text] of [
      [1, '보안점검관은 분기마다 1회 사무실을 점검한다.'],
      [2, '점검 결과는 5일 이내에 보고한다.'],
    ] as const) {
      await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id) values (${`s${n}`}, 'd1', ${`s${n}`}, 'article', ${`제${n}조`}, ${text}, 20, 'v1')`;
      await sql`insert into version_segments (version_id, ordinal, segment_id, key, label) values ('v1', ${n}, ${`s${n}`}, ${`제${n}조`}, ${`제${n}조`})`;
      await sql`insert into topic_evidence (topic_id, segment_id, document_id) values ('t1', ${`s${n}`}, 'd1')`;
    }
    // The page as the agents first wrote it.
    expect((await write()).seq).toBe(1);
  });

  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
  });

  it('keeps a locked section word for word through the writer, publishes the rest, and asks a person about the section', async () => {
    const was = await current();
    // A page with a section a person settled (written in the agent's name here, so the writer may rewrite it all).
    const settled = '## 점검 절차\n\n- 점검관은 분기마다 사무실을 점검하고 결과를 남긴다. [@s1]';
    const two = (await storeRevision({
      ...draftOf({ title: was.title, summary: was.summary, body: `${settled}\n\n${was.body}` }, 'by-hand-1'),
      ifCurrent: was.id,
    }))!;
    expect(await locks.lockSection(was.article_id, 'h-점검-절차', '법무 검토를 마친 문구', PERSON)).toMatchObject({
      key: 'h-점검-절차',
      heading: '점검 절차',
    });
    expect(await locks.lockSection(was.article_id, 'h-없는-절', '없음', PERSON)).toBeNull();

    // A new clause: the writer writes the page anew, without the settled section.
    await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id) values ('s3', 'd1', 's3', 'article', '제3조', '점검표는 3년간 보관한다.', 20, 'v1')`;
    await sql`insert into version_segments (version_id, ordinal, segment_id, key, label) values ('v1', 3, 's3', '제3조', '제3조')`;
    await sql`insert into topic_evidence (topic_id, segment_id, document_id) values ('t1', 's3', 'd1')`;
    await sql`update topics set dirty = true, dirty_reasons = ${sql.json([{ type: 'added', to: 's3', version_id: 'v1' }] as never)} where id = 't1'`;
    const run = await write();
    expect(run.seq).toBe(3);
    const now = await current();
    expect(now.id).not.toBe(two.revisionId);
    // The settled section stands as the person left it; the rest is the writer's, with the new clause.
    expect(now.body.startsWith(settled)).toBe(true);
    expect(now.body).toContain('3년간 보관한다');
    // …and a person is asked whether the section should go, against the revision just published.
    const asked = await sql<
      { id: string; base_revision_id: string; body: string; reasons: Array<Record<string, unknown>> }[]
    >`select id, base_revision_id, body, reasons from proposals where status = 'pending'`;
    expect(asked).toHaveLength(1);
    expect(asked[0]!.base_revision_id).toBe(now.id);
    expect(asked[0]!.body).not.toContain('점검 절차');
    expect(asked[0]!.reasons).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'section_locked', key: 'h-점검-절차', name: '점검 절차', dropped: true }),
        expect.objectContaining({ type: 'added', to: 's3' }),
      ]),
    );
    // The reason is named for the reviewer by the section's heading.
    const { reasonsFor } = await import('../src/api/ai-view.ts');
    expect((await reasonsFor(VIEWER, asked[0]!.reasons)).items[0]).toMatchObject({
      type: 'section_locked',
      name: '점검 절차',
    });
    // Turned down: the same change is not asked again while its sources stand.
    expect(await approve.rejectProposal(asked[0]!.id, PERSON, '이 절은 유지한다', 'worse')).toEqual({ ok: true });
  });

  it('publishes nothing when only a locked section would change, and proposes it instead', async () => {
    const was = await current();
    const kept = draftOf(
      { title: was.title, summary: was.summary, body: was.body.replace('분기마다 사무실을', '매월 사무실을') },
      'only-1',
    );
    const out = await locks.keepLockedSections(
      {
        article_id: was.article_id,
        revision_id: was.id,
        title: was.title,
        summary: was.summary,
        body: was.body,
        meta: null,
      },
      kept,
    );
    expect(out).toMatchObject({ asks: true, only: true });
    expect(kept.body).toBe(was.body);
    expect(out.asked(kept).body).toContain('매월 사무실을');
  });

  it('carries what a kept section needs: its citations, amendment records, links and people’s lines', async () => {
    const was = await current();
    const lineOfPerson = '- 점검관은 분기마다 사무실을 점검하고 결과를 남긴다. [@s1]';
    const { lineKey } = await import('../src/compile/human.ts');
    const prior = {
      article_id: was.article_id,
      revision_id: was.id,
      title: was.title,
      summary: was.summary,
      body: was.body.replace(lineOfPerson, `${lineOfPerson} {{개정:am_keep}}\n- 관련: [[보안 점검]] [@s1]`),
      meta: {
        amendments: [{ id: 'am_keep', kind: 'modified' }],
        human: { lines: [{ h: lineKey(lineOfPerson), by: PERSON.name, seq: 2 }] },
      } as never,
    };
    const draft = {
      ...draftOf(
        {
          title: was.title,
          summary: was.summary,
          body: prior.body.replace(/## 점검 절차[\s\S]*?\n\n(?=##)/, '## 점검 절차\n\n- 다르게 썼다. [@s2]\n\n'),
        },
        'carry-1',
        { amendments: [] },
      ),
      evidenceIds: ['s2'],
    };
    const out = await locks.keepLockedSections(prior, draft);
    expect(out.asks).toBe(true);
    expect(draft.body).toBe(prior.body);
    expect(draft.evidenceIds).toEqual(expect.arrayContaining(['s1', 's2']));
    expect((draft.meta as { amendments: Array<{ id: string }> }).amendments.map((m) => m.id)).toContain('am_keep');
    expect((draft.meta as { human: { lines: Array<{ by: string }> } }).human.lines).toEqual([
      expect.objectContaining({ by: PERSON.name }),
    ]);
    expect(draft.links.map((l) => l.target)).toContain('보안 점검');
  });

  it('does not keep a section whose passages left the page: then nothing is published, and a person decides on the whole draft', async () => {
    const was = await current();
    await sql`insert into documents (id, collection_id, title, title_norm, audience_id, current_version_id) values ('d2', 'col1', '다른 내규', '다른내규', 'aud_all', null)`;
    await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id) values ('s9', 'd2', 's9', 'article', '제9조', '다른 문서의 조항.', 20, 'v1')`;
    const prior = {
      article_id: was.article_id,
      revision_id: was.id,
      title: was.title,
      summary: was.summary,
      body: was.body.replace('[@s1]', '[@s9]'),
      meta: null,
    };
    const draft = draftOf(
      { title: was.title, summary: was.summary, body: was.body.replace('분기마다 사무실을', '매월 사무실을') },
      'blocked-1',
    );
    const out = await locks.keepLockedSections(prior, draft);
    expect(out).toMatchObject({ asks: true, only: true });
    expect(draft.body).toContain('매월 사무실을');
  });

  it('follows a locked section whose heading a person reworded', async () => {
    const was = await current();
    const next = was.body.replace('## 점검 절차', '## 사무실 점검 절차');
    await locks.followLocks(was.article_id, was.body, next);
    expect((await locks.locksOf(was.article_id)).map((l) => [l.key, l.heading])).toEqual([
      ['h-사무실-점검-절차', '사무실 점검 절차'],
    ]);
    await locks.followLocks(was.article_id, next, was.body);
    expect(await locks.unlockSection(was.article_id, 'h-점검-절차')).toBe(true);
    expect(await locks.locksOf(was.article_id)).toEqual([]);
  });

  it('remembers a revert with the reason picked, tells the writer, and shows it in the history until a source has a new edition', async () => {
    const was = await current();
    const agentRev = (await storeRevision({
      ...draftOf(
        {
          title: was.title,
          summary: was.summary,
          body: `${was.body}\n\n- 점검관은 점검이 끝나면 사진을 남긴다. [@s2]`,
        },
        'undo-1',
      ),
      stats: { prompt_version: 'pv-1' },
      ifCurrent: was.id,
    }))!;
    const back = (await storeRevision({
      ...draftOf({ title: was.title, summary: was.summary, body: was.body }, 'undo-1'),
      changeKind: 'revert',
      author: { type: 'user', id: PERSON.id, name: PERSON.name },
      model: null,
      ifCurrent: agentRev.revisionId,
    }))!;
    const kept = await approve.rememberUndone({
      articleId: was.article_id,
      undoneId: agentRev.revisionId,
      restoredSeq: was.seq,
      by: PERSON,
      reason: '사진 규정은 없다',
      code: 'unsupported',
      revertId: back.revisionId,
    });
    expect(kept).toMatch(/^prp_/);
    const [memory] = await sql<
      { rejected: Record<string, unknown> }[]
    >`select stats->'rejected' as rejected from proposals where id = ${kept}`;
    expect(memory!.rejected).toMatchObject({
      code: 'reverted',
      because: 'unsupported',
      revert_id: back.revisionId,
      recipe: 'pv-1',
    });
    // The same inputs are not written up again; the reason, picked and in words, reaches the writer.
    expect(await proposals.knownProposal('t1', 'aud_all@0', 'undo-1', null)).toMatchObject({
      id: kept,
      status: 'rejected',
    });
    expect((await proposals.rejectionNotes('t1', 'aud_all@0')).join('\n')).toContain(
      '근거가 부족함 — 사진 규정은 없다',
    );
    // The history shows it under the revert, standing while the sources are as they were.
    const history = await views.articleHistory(VIEWER, was.article_id);
    expect(history!.revisions.find((r) => r.seq === back.seq)!.undo).toEqual({
      because: 'unsupported',
      note: '사진 규정은 없다',
      by_name: PERSON.name,
      standing: true,
      lifted: null,
    });
    await sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq)
              values ('v2', 'd1', 'col1', '점검 내규.txt', 'txt', 100, 'y', 'k2', 'linked', 2)`;
    await sql`update documents set current_version_id = 'v2' where id = 'd1'`;
    expect(
      (await views.articleHistory(VIEWER, was.article_id))!.revisions.find((r) => r.seq === back.seq)!.undo,
    ).toMatchObject({ standing: false });
    await sql`update documents set current_version_id = 'v1' where id = 'd1'`;
    // An agent's revision names no seat as its author.
    expect(history!.revisions.find((r) => r.seq === agentRev.seq)).toMatchObject({ author_name: null, agent: null });

    // Going back to an older text than the revert's leaves the memory; undoing the revert itself lifts it.
    expect(
      await approve.liftUndone({
        articleId: was.article_id,
        restoredSeq: was.seq,
        by: PERSON,
        revisionId: back.revisionId,
      }),
    ).toBe(0);
    const again = (await storeRevision({
      ...draftOf(
        {
          title: was.title,
          summary: was.summary,
          body: `${was.body}\n\n- 점검관은 점검이 끝나면 사진을 남긴다. [@s2]`,
        },
        'undo-1',
      ),
      changeKind: 'revert',
      author: { type: 'user', id: PERSON.id, name: PERSON.name },
      model: null,
      ifCurrent: back.revisionId,
    }))!;
    expect(
      await approve.liftUndone({
        articleId: was.article_id,
        restoredSeq: agentRev.seq,
        by: PERSON,
        revisionId: again.revisionId,
      }),
    ).toBe(1);
    expect(await proposals.knownProposal('t1', 'aud_all@0', 'undo-1', null)).toBeUndefined();
    expect((await proposals.rejectionNotes('t1', 'aud_all@0')).join('\n')).not.toContain('사진 규정은 없다');
    expect(
      (await views.articleHistory(VIEWER, was.article_id))!.revisions.find((r) => r.seq === back.seq)!.undo,
    ).toMatchObject({ standing: false, lifted: { by_name: PERSON.name, seq: again.seq } });
  });

  it('names people to those signed in, and only their role to a guest', async () => {
    const GUEST = {
      guest: true,
      userId: '',
      login: '',
      name: '',
      isAdmin: false,
      clearance: 0,
      principals: ['all'],
      audiences: ['aud_all'],
    } as never;
    const was = await current();
    // The page as it is now was saved by a person (the revert undone above).
    const signedIn = await views.loadArticle(VIEWER, was.article_id);
    const guest = await views.loadArticle(GUEST, was.article_id);
    expect(signedIn!.revision).toMatchObject({ author_type: 'user', author_name: PERSON.name });
    expect(guest!.revision).toMatchObject({ author_type: 'user', author_name: null });
    expect(guest!.content_revision?.author_name ?? null).toBeNull();
    // The history: who saved, who undid a revert, who turned a proposal down.
    const mine = (await views.articleHistory(VIEWER, was.article_id))!;
    const theirs = (await views.articleHistory(GUEST, was.article_id))!;
    const person = mine.revisions.find((r) => r.author_type === 'user')!;
    expect(person.author_name).toBe(PERSON.name);
    expect(theirs.revisions.find((r) => r.seq === person.seq)!.author_name).toBeNull();
    const undone = mine.revisions.find((r) => r.undo?.lifted)!;
    expect(undone.undo).toMatchObject({ by_name: PERSON.name, lifted: { by_name: PERSON.name } });
    expect(theirs.revisions.find((r) => r.seq === undone.seq)!.undo).toMatchObject({
      by_name: null,
      lifted: { by_name: null, seq: undone.undo!.lifted!.seq },
    });
    const decided = mine.proposals.find((x) => x.decided_by_name);
    expect(decided?.decided_by_name).toBe(PERSON.name);
    expect(theirs.proposals.find((x) => x.id === decided!.id)!.decided_by_name).toBeNull();
    // The recent changes: neither on the line nor in what the event recorded.
    const feedOf = async (v: never) =>
      (await views.recentEvents(v, 50, undefined, 'all')).filter(
        (e) => e.subject_id === was.article_id && e.author_type === 'user',
      );
    const named = await feedOf(VIEWER);
    expect(named.length).toBeGreaterThan(0);
    expect(named.every((e) => e.author_name === PERSON.name && e.data.author_name === PERSON.name)).toBe(true);
    const unnamed = await feedOf(GUEST);
    expect(unnamed.map((e) => e.id)).toEqual(named.map((e) => e.id));
    expect(unnamed.every((e) => e.author_name === null && !('author_name' in e.data))).toBe(true);
    expect(JSON.stringify(await views.homeEvents(GUEST))).not.toContain(PERSON.name);
  });

  it('keeps a maintenance run out of the page changes, and gives its rewrites beside them', async () => {
    const was = await current();
    const run = (await storeRevision({
      ...draftOf(
        { title: was.title, summary: was.summary, body: `${was.body}\n\n- 정기 갱신으로 다시 쓴 줄. [@s2]` },
        'run-1',
      ),
      stats: { run: 'refresh' },
      ifCurrent: was.id,
    }))!;
    const pages = await views.recentEvents(VIEWER, 50, undefined, 'pages');
    expect(pages.map((e) => e.seq)).not.toContain(run.seq);
    expect(pages.length).toBeGreaterThan(0);
    const runs = await views.recentEvents(VIEWER, 50, undefined, 'runs');
    expect(runs.map((e) => [e.seq, e.run])).toEqual([[run.seq, 'refresh']]);
    expect((await views.homeEvents(VIEWER)).map((e) => e.seq)).not.toContain(run.seq);
    expect((await views.recentEvents(VIEWER, 50, undefined, 'all')).map((e) => e.seq)).toContain(run.seq);
  });

  it('counts only an agent’s revision as part of a run, not a person’s edit or a pass over the links made on it', async () => {
    const was = await current();
    // Both are saved with the stats of the revision they were made on (api/edit.ts, compile/detail.ts): the run's.
    const [row] = await sql<{ stats: Record<string, unknown> }[]>`select stats from revisions where id = ${was.id}`;
    const stats = row!.stats;
    expect(stats.run).toBe('refresh');
    const body = `${was.body}\n\n- 사람이 덧붙인 줄. [@s2]`;
    const edit = (await storeRevision({
      ...draftOf({ title: was.title, summary: was.summary, body }, 'run-1'),
      changeKind: 'edit',
      author: { type: 'user', id: PERSON.id, name: PERSON.name },
      model: null,
      stats,
      ifCurrent: was.id,
    }))!;
    const links = (await storeRevision({
      ...draftOf({ title: was.title, summary: was.summary, body: `${body}\n\n## 자세히 보기` }, 'run-1'),
      changeKind: 'links',
      author: { type: 'system', id: null, name: null },
      stats,
      ifCurrent: edit.revisionId,
    }))!;
    const pages = await views.recentEvents(VIEWER, 50, undefined, 'pages');
    expect(pages.filter((e) => e.seq === edit.seq || e.seq === links.seq).map((e) => [e.seq, e.run])).toEqual([
      [links.seq, null],
      [edit.seq, null],
    ]);
    const runs = await views.recentEvents(VIEWER, 50, undefined, 'runs');
    expect(runs.map((e) => e.seq)).not.toContain(edit.seq);
    expect(runs.map((e) => e.seq)).not.toContain(links.seq);
  });

  it('lists a page changed more than once as one line on the home page, at its latest change', async () => {
    const was = await current();
    const changes = (await views.recentEvents(VIEWER, 50, undefined, 'changes')).filter(
      (e) => e.subject_id === was.article_id,
    );
    expect(changes.length).toBeGreaterThan(1);
    const home = (await views.homeEvents(VIEWER)).filter((e) => e.subject_id === was.article_id);
    expect(home.map((e) => e.seq)).toEqual([was.seq]);
  });

  it('narrows the feed to what people did or to what the AI did, and gives the first drafts on their own', async () => {
    const all = await views.recentEvents(VIEWER, 50, undefined, 'changes');
    const people = await views.recentEvents(VIEWER, 50, undefined, 'changes', { by: 'people' });
    const ai = await views.recentEvents(VIEWER, 50, undefined, 'changes', { by: 'ai' });
    expect(people.length).toBeGreaterThan(0);
    expect(people.every((e) => e.actor === `user:${PERSON.id}`)).toBe(true);
    expect(ai.length).toBeGreaterThan(0);
    expect(ai.every((e) => e.subject_type === 'article' && !e.actor.startsWith('user:'))).toBe(true);
    // Every change to the page is one or the other.
    expect([...people, ...ai].map((e) => e.id).sort()).toEqual(all.map((e) => e.id).sort());
    // The first drafts the page changes leave out, for the list to have beside them.
    expect(all.some((e) => e.kind === 'article.created')).toBe(false);
    const drafts = await views.recentEvents(VIEWER, 50, undefined, 'drafts');
    expect(drafts.map((e) => [e.kind, e.seq])).toEqual([['article.created', 1]]);
    // Beside a page of the feed: only what is newer than the page's last line.
    expect(await views.recentEvents(VIEWER, 50, undefined, 'drafts', { after: drafts[0]!.id })).toEqual([]);
  });
});
