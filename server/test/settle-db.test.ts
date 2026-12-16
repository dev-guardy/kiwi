/**
 * A proposal nobody asked to see is settled by the publishing policy (review/settle.ts), against a
 * database of its own: a review that held one claim, a draft that lost lines to the verifier, a
 * page that moved on only by its links, and everything that still waits for a person. No model is
 * called; the search index is a stub.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

vi.mock('../src/search/indexer.ts', async (original) => ({
  ...(await original<typeof import('../src/search/indexer.ts')>()),
  indexArticle: async () => {},
}));

const db = await createTestDatabase();
Object.assign(process.env, { DATABASE_URL: db?.url ?? NO_DATABASE_URL });

const LINES = [
  '당직 근무자는 매일 상황을 보고한다.',
  '보고는 오전 9시까지 마친다.',
  '휴일에는 대리자가 보고를 맡는다.',
  '보고 내용은 3년 동안 보관한다.',
  '보고서는 정해진 서식으로 작성한다.',
];
const body = (lines: string[]) => `## 보고\n${lines.map((l) => `- ${l} [@seg_${LINES.indexOf(l) + 1}]`).join('\n')}`;

describe.skipIf(!db)('settling what waits for nobody', () => {
  type Sql = typeof import('../src/db.ts').sql;
  let sql: Sql;
  let S: typeof import('../src/review/settle.ts');
  let settings: typeof import('../src/settings.ts');
  let claimKey: typeof import('../src/compile/change.ts').claimKey;
  let author: string;
  let n = 0;

  /** A waiting proposal for the page of a topic of its own, so that no test stands on another's page. */
  const proposal = async (
    o: {
      lines?: string[];
      topic?: string;
      base?: string | null;
      reasons?: object[];
      importance?: object[];
      stage?: string;
      pageStatus?: string;
      stats?: object;
    } = {},
  ) => {
    const id = `prp_${++n}`;
    const topic = o.topic ?? `top_${n}`;
    await sql`insert into topics (id, kind, name, name_norm) values (${topic}, 'concept', ${`당직 보고 ${n}`}, ${`당직보고${n}`}) on conflict do nothing`;
    const text = body(o.lines ?? LINES);
    const segs = [...text.matchAll(/\[@(seg_\d)\]/g)].map((m) => m[1]!);
    await sql`
      insert into proposals (id, topic_id, variant_key, base_revision_id, title, summary, body, required_audiences, level, change_kind, evidence_segment_ids, evidence_document_ids,
                             input_hash, fingerprint, author_profile_id, author_profile_version, review_stage, importance, model, reasons, page_status, stats,
                             sources, article_id)
      values (${id}, ${topic}, 'aud_all', ${o.base ?? null}, ${`당직 보고 ${topic}`}, '', ${text}, '{aud_all}', 0, 'created', ${segs}, '{doc_a}',
              ${`h${n}`}, ${`f${n}`}, ${author}, 1, ${o.stage ?? 'held'}, ${sql.json((o.importance ?? []) as never)}, 'stub-writer',
              ${sql.json((o.reasons ?? []) as never)}, ${o.pageStatus ?? 'published'}, ${sql.json((o.stats ?? {}) as never)},
              '[{"document_id":"doc_a","version_id":"ver_doc_a"}]',
              (select id from articles where topic_id = ${topic} and variant_key = 'aud_all'))`;
    return { id, topic };
  };
  const held = async (proposalId: string, topic: string, claim: string, outcome = 'held') => {
    await sql`
      insert into proposal_reviews (id, proposal_id, topic_id, round, outcome, items)
      values (${`prv_${proposalId}`}, ${proposalId}, ${topic}, 1, 'held',
              ${sql.json([{ claim, claim_key: claimKey(claim), removed: false, issue: 'unsupported', outcome, resolved: false, why: '근거에 없는 내용' }] as never)})`;
  };
  const page = async (topic: string) =>
    (
      await sql<{ status: string; body: string; meta: Record<string, unknown>; revision: string; seq: number }[]>`
        select a.status, r.body, r.meta, r.id as revision, r.seq from articles a join revisions r on r.id = a.current_revision_id where a.topic_id = ${topic}`
    )[0];
  const status = async (id: string) =>
    (
      await sql<
        { status: string; decision_note: string }[]
      >`select status, decision_note from proposals where id = ${id}`
    )[0]!;

  beforeAll(async () => {
    const dbModule = await import('../src/db.ts');
    sql = dbModule.sql;
    await assertThrowaway(sql);
    await dbModule.migrate();
    const { collectionId } = await (await import('../src/seed.ts')).seed();
    S = await import('../src/review/settle.ts');
    settings = await import('../src/settings.ts');
    claimKey = (await import('../src/compile/change.ts')).claimKey;
    author = (await (await import('../src/agents/store.ts')).defaultAgent()).id;
    await sql`insert into documents (id, collection_id, title, title_norm, audience_id, level) values ('doc_a', ${collectionId}, '당직 규정', '당직규정', 'aud_all', 0)`;
    await sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key) values ('ver_doc_a', 'doc_a', ${collectionId}, 'x.txt', 'txt', 1, 'a', 'a')`;
    await sql`update documents set current_version_id = 'ver_doc_a' where id = 'doc_a'`;
    for (const [i, text] of LINES.entries()) {
      const seg = `seg_${i + 1}`;
      await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id) values (${seg}, 'doc_a', ${seg}, 'article', ${`제${i + 1}조`}, ${text}, 20, 'ver_doc_a')`;
      await sql`insert into version_segments (version_id, ordinal, segment_id, key, label) values ('ver_doc_a', ${i + 1}, ${seg}, ${`제${i + 1}조`}, ${`제${i + 1}조`})`;
    }
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
  });

  it('publishes a held review without the disputed claim, and keeps the dispute with the revision', async () => {
    const p = await proposal({ importance: [{ rule: 'new_synthesis', count: 2 }] });
    await held(p.id, p.topic, LINES[1]!);
    expect(await S.settle(p.id)).toMatchObject({ taken: 1, published: expect.stringMatching(/^rev_/) });
    const now = await page(p.topic);
    expect(now!.status).toBe('published');
    expect(now!.body).toBe(body(LINES.filter((l) => l !== LINES[1])));
    // Nobody approved it: the revision says the policy published it, and what was taken out.
    expect(now!.meta.approved).toBeUndefined();
    expect(now!.meta.settled).toMatchObject({
      policy: 'unsettled',
      held_for: 'important',
      proposal_id: p.id,
      disputed: [{ claim: LINES[1], issue: 'unsupported', outcome: 'held' }],
    });
    expect(await status(p.id)).toEqual({ status: 'approved', decision_note: 'policy:unsettled' });
    const [stored] = await sql<{ evidence_segment_ids: string[] }[]>`
      select evidence_segment_ids from proposals where id = ${p.id}`;
    expect(stored!.evidence_segment_ids).toEqual(['seg_1', 'seg_3', 'seg_4', 'seg_5']);
  });

  it('publishes a draft that lost lines to the verifier as its writer left it: doubted, for the patrol to write again', async () => {
    const p = await proposal({
      stage: 'none',
      pageStatus: 'needs_review',
      reasons: [{ type: 'claims_held', count: 5 }],
    });
    expect((await S.settle(p.id)).published).toBeTruthy();
    expect((await page(p.topic))!.status).toBe('needs_review');
    expect((await page(p.topic))!.meta.settled).toMatchObject({ held_for: 'person' });
  });

  it('leaves alone what people asked to see, and what the policy holds for them', async () => {
    const waits = async (id: string, why: string) => {
      expect(await S.settle(id)).toMatchObject({ published: null, why });
      expect((await status(id)).status).toBe('pending');
    };
    // The wiki holds every change for review.
    await settings.setSetting(settings.AI_PUBLISH_KEY, 'review', null);
    await waits((await proposal()).id, 'policy');
    await settings.setSetting(settings.AI_PUBLISH_KEY, 'auto', null);
    // Important changes need another perspective's passed review, or a person.
    await settings.setSetting(settings.IMPORTANT_PUBLISH_KEY, 'other', null);
    await waits((await proposal({ importance: [{ rule: 'new_synthesis', count: 2 }] })).id, 'policy');
    // A change that is not important is not held by that rule.
    expect((await S.settle((await proposal()).id)).published).toBeTruthy();
    await settings.setSetting(settings.IMPORTANT_PUBLISH_KEY, 'self', null);
    // The installation settles nothing by itself.
    await settings.setSetting(settings.UNSETTLED_PUBLISH_KEY, 'person', null);
    await waits((await proposal()).id, 'policy');
    await settings.setSetting(settings.UNSETTLED_PUBLISH_KEY, 'publish', null);
    // A review still to come, a verifier that could not be asked, a section a person locked.
    await waits((await proposal({ stage: 'in_review' })).id, 'in_review');
    await waits((await proposal({ stats: { verify: { failed: true } } })).id, 'unverifiable');
    await waits((await proposal({ reasons: [{ type: 'section_locked', key: 'k' }] })).id, 'locked');
  });

  it('does not publish what is no page once the disputed claims are out', async () => {
    const p = await proposal({ lines: LINES.slice(0, 3) });
    await held(p.id, p.topic, LINES[0]!, 'ask_person');
    expect(await S.settle(p.id)).toMatchObject({ published: null, why: 'nothing_left', taken: 1 });
    expect((await status(p.id)).status).toBe('pending');
    expect(await page(p.topic)).toBeUndefined();
  });

  it('sets aside upkeep that says less than the page, and publishes over a page that moved on only by its links', async () => {
    const first = await proposal();
    await S.settle(first.id);
    const one = (await page(first.topic))!;

    // The patrol ties the page's links again: a revision of its own that changes no statement.
    const linked = 'rev_links_1';
    await sql`
      insert into revisions (id, article_id, seq, title, body, required_audiences, level, input_hash, change_kind, author, author_type)
      select ${linked}, article_id, 2, title, body, required_audiences, level, 'x', 'links', 'system', 'system' from revisions where id = ${one.revision}`;
    await sql`update articles set current_revision_id = ${linked} where topic_id = ${first.topic}`;

    // Upkeep that came out with fewer statements than the page has: set aside, the page stays.
    const thin = await proposal({
      topic: first.topic,
      base: linked,
      lines: LINES.slice(0, 3),
      stage: 'none',
      reasons: [
        { type: 'patrol', duty: 'refresh' },
        { type: 'claims_held', count: 4 },
      ],
    });
    expect(await S.settle(thin.id)).toMatchObject({ published: null, why: 'thinner' });
    expect(await status(thin.id)).toEqual({ status: 'superseded', decision_note: 'policy:thinner' });
    expect((await page(first.topic))!.revision).toBe(linked);

    // A change written against the revision before the links were tied is still a change to this page.
    const next = await proposal({ topic: first.topic, base: one.revision, lines: [...LINES].reverse() });
    expect((await S.settle(next.id)).published).toBeTruthy();
    expect((await page(first.topic))!.seq).toBe(3);
  });

  it('gives a change back to the writer when the page moved on by more than its links', async () => {
    const first = await proposal();
    await S.settle(first.id);
    const stale = await proposal({ topic: first.topic, base: 'rev_gone', lines: [...LINES].reverse() });
    expect(await S.settle(stale.id)).toMatchObject({ published: null, why: 'stale' });
    expect((await status(stale.id)).status).toBe('outdated');
    expect((await sql<{ dirty: boolean }[]>`select dirty from topics where id = ${first.topic}`)[0]!.dirty).toBe(true);
  });

  it('sets aside a proposal whose topic was withdrawn', async () => {
    const p = await proposal();
    await sql`update topics set status = 'retired' where id = ${p.topic}`;
    expect(await S.settle(p.id)).toMatchObject({ published: null, why: 'withdrawn' });
    expect(await status(p.id)).toEqual({ status: 'superseded', decision_note: 'policy:withdrawn' });
  });

  it('a round settles what waits, the oldest first, and does not try again the same day what it left', async () => {
    await sql`update proposals set status = 'superseded' where status = 'pending'`;
    const a = await proposal();
    const b = await proposal({ stage: 'none', reasons: [{ type: 'section_locked', key: 'k' }] });
    // A third whose topic was withdrawn meanwhile is set aside: neither published nor left for anyone.
    const c = await proposal();
    await sql`update topics set status = 'retired' where id = ${c.topic}`;
    expect(await S.settleRound()).toMatchObject({ settled: 1, aside: 1, left: 1 });
    expect((await status(c.id)).status).toBe('superseded');
    expect((await status(a.id)).status).toBe('approved');
    expect((await status(b.id)).status).toBe('pending');
    expect(await S.settleRound()).toMatchObject({ settled: 0, left: 0 });
  });
});
