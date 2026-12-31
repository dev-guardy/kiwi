/**
 * A review by another perspective, against a database of its own: a proposal for a new page that
 * says a duty officer reports daily, a counter-evidence reviewer that finds, in another document,
 * that on holidays the report is weekly, and what follows under each publishing policy. The model
 * and the search index are stubs; the checks of the reviewer's reply, the verifier's check of its
 * fix, the stored rounds, memory and the publishing decision are the real code.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const PASSAGE_A = '당직 근무자는 매일 보고한다.';
const PASSAGE_B = '휴일에는 당직 근무자가 주 1회 보고한다.';
const FIX = '당직 근무자는 평일에는 매일, 휴일에는 주 1회 보고한다. [S1][S2]';

const model = vi.hoisted(() => ({
  /** What the stub reviewer says about C1. */
  review: 'contradicted' as 'contradicted' | 'nothing' | 'bad_quote' | 'own_passage' | 'unsupported',
  reviews: 0,
  /** What the stub verifier says of every line. */
  verdict: 'ok' as 'ok' | 'fix' | 'names' | 'drop' | 'fails' | 'silent',
  /** What bears a sentence out that the verifier did not find (social/borne.ts), and what that is to it. */
  borne: null as null | { quote: string; is: string },
}));

vi.mock('../src/llm/client.ts', async (original) => {
  const real = await original<typeof import('../src/llm/client.ts')>();
  return {
    ...real,
    chatJson: vi.fn(async (o: { purpose: string; user: string }, schema: { parse: (x: unknown) => unknown }) => {
      // A line put in words that do not name the source: only one that is asked to be written again is answered.
      if (o.purpose === 'compile.unname')
        return schema.parse({ lines: /\[살필 줄\]|\[전\]/.test(o.user) ? [] : [{ n: 1, text: `${PASSAGE_A}[S1]` }] });
      if (o.purpose === 'review.borne')
        return schema.parse({ lines: [{ n: 1, s: 1, quote: model.borne?.quote ?? '', is: model.borne?.is ?? '' }] });
      if (o.purpose !== 'review.check') throw new Error(`unexpected call ${o.purpose}`);
      model.reviews++;
      // A second round reads the fixed sentence, and has nothing more to say about it.
      if (model.review === 'nothing' || o.user.includes('C1: 당직 근무자는 평일에는'))
        return schema.parse({ items: [] });
      if (model.review === 'own_passage' || model.review === 'unsupported')
        return schema.parse({
          items: [
            {
              claim: 'C1',
              // Its own passage says otherwise: no other passage is needed to know the sentence is wrong.
              issue: model.review === 'own_passage' ? 'contradicted' : 'unsupported',
              severity: 'major',
              evidence: ['S1'],
              counter: model.review === 'own_passage' ? ['S1'] : [],
              quote: '매일 보고한다',
              fix: { action: 'remove', text: '' },
              why: '근거는 매일 보고한다고 한다.',
            },
            // An entry in no form it was asked for costs the others nothing.
            { claim: 'C1', issue: 'none', why: '문제 없음' },
          ],
        });
      const quote =
        model.review === 'bad_quote' ? '휴일에는 보고하지 않는다' : '휴일에는 당직 근무자가 주 1회 보고한다';
      return schema.parse({
        items: [
          {
            claim: 'C1',
            issue: 'contradicted',
            severity: 'major',
            evidence: ['S1'],
            counter: ['S2'],
            quote,
            fix: { action: 'both', text: FIX },
            why: '휴일의 보고 주기가 빠졌다.',
          },
        ],
      });
    }),
    // The verifier: every line it is shown stands, quoting the passages it cites.
    chat: vi.fn(async (o: { purpose: string; user: string }) => {
      if (o.purpose !== 'compile.verify') throw new Error(`unexpected call ${o.purpose}`);
      if (model.verdict === 'fails') throw new Error('no verifier');
      const shown = [...o.user.slice(o.user.lastIndexOf('L1')).matchAll(/^L(\d+)/gm)].map((m) => Number(m[1]));
      if (model.verdict === 'silent') shown.length = 0;
      const said =
        model.verdict === 'fix'
          ? { text: `${PASSAGE_A} [S1]` }
          : model.verdict === 'names'
            ? { text: `「규정 doc_a」 제1조에 따라 ${PASSAGE_A} [S1]` }
            : model.verdict === 'drop'
              ? { why: '근거 없음' }
              : {};
      const quotes = [
        { s: 1, quote: PASSAGE_A.replace(/\.$/, '') },
        { s: 2, quote: PASSAGE_B.replace(/\.$/, '') },
      ];
      return {
        text: JSON.stringify({
          lines: shown.map((line) => ({
            line,
            verdict: model.verdict === 'names' ? 'fix' : model.verdict,
            kind: 'fact',
            quotes,
            ...said,
          })),
        }),
        truncated: false,
        promptTokens: 0,
        completionTokens: 0,
        ms: 0,
      };
    }),
  };
});
// The counter-evidence search: the passage nearest the claim's own is the other document's.
vi.mock('../src/compile/discover.ts', async (original) => ({
  ...(await original<typeof import('../src/compile/discover.ts')>()),
  indexNearness: {
    vectorsOf: async (ids: string[]) => new Map(ids.map((id) => [id, [1, 0]])),
    nearest: async () => [[{ segment_id: 'seg_b1', document_id: 'doc_b', cosine: 0.9 }]],
  },
}));
vi.mock('../src/search/os.ts', async (original) => ({
  ...(await original<typeof import('../src/search/os.ts')>()),
  os: async () => ({ hits: { hits: [] } }),
}));
vi.mock('../src/search/indexer.ts', async (original) => ({
  ...(await original<typeof import('../src/search/indexer.ts')>()),
  indexArticle: async () => {},
}));

const db = await createTestDatabase();
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  LLM_BASE_URL: 'http://127.0.0.1:1',
  LLM_MODEL: 'stub-writer',
});

describe.skipIf(!db)('a review by another perspective', () => {
  type Sql = typeof import('../src/db.ts').sql;
  let sql: Sql;
  let store: typeof import('../src/agents/store.ts');
  let P: typeof import('../src/agents/profiles.ts');
  let review: typeof import('../src/review/task.ts');
  let settings: typeof import('../src/settings.ts');
  let atSeat: typeof import('../src/agents/activity.ts').atSeat;
  let general: import('../src/agents/profiles.ts').Profile;
  let counter: import('../src/agents/profiles.ts').Profile;
  const by = { id: null, name: 'test' };
  let n = 0;

  /** A proposal for a new page, waiting for its review: one sentence, citing document A. */
  const proposal = async (sentence = PASSAGE_A, reasons: object[] = []) => {
    const id = `prp_${++n}`;
    // One proposal waits per page: a new one takes the place of the one before.
    await sql`update proposals set status = 'superseded' where topic_id = 'top_duty' and status = 'pending'`;
    await sql`
      insert into proposals (id, topic_id, variant_key, title, summary, body, required_audiences, level, change_kind, evidence_segment_ids, evidence_document_ids,
                             input_hash, fingerprint, author_profile_id, author_profile_version, review_stage, importance, model, reasons)
      values (${id}, 'top_duty', 'aud_all', '당직 보고', '', ${`## 보고\n- ${sentence} [@seg_a1]`}, '{aud_all}', 0, 'created', '{seg_a1}', '{doc_a}',
              ${`h${n}`}, ${`f${n}`}, ${general.id}, 1, 'in_review', '[{"rule":"new_synthesis","count":2}]', 'stub-writer', ${sql.json(reasons as never)})`;
    return id;
  };
  const run = (id: string, as: import('../src/agents/profiles.ts').Profile) =>
    atSeat(
      'agt_01',
      String(n),
      () =>
        review.reviewTask(
          { proposal: id },
          {
            id: String(n),
            kind: 'review',
            key: id,
            payload: {},
            priority: 60,
            attempts: 1,
            max_attempts: 3,
            agent_id: null,
            ordered_by: null,
          },
        ),
      { id: as.id, version: as.version },
    ) as Promise<Record<string, unknown>>;

  beforeAll(async () => {
    const dbModule = await import('../src/db.ts');
    sql = dbModule.sql;
    await assertThrowaway(sql);
    await dbModule.migrate();
    const { collectionId } = await (await import('../src/seed.ts')).seed();
    store = await import('../src/agents/store.ts');
    P = await import('../src/agents/profiles.ts');
    review = await import('../src/review/task.ts');
    settings = await import('../src/settings.ts');
    atSeat = (await import('../src/agents/activity.ts')).atSeat;
    await (await import('../src/agents/roster.ts')).ensureSeats();
    for (const [doc, seg, text] of [
      ['doc_a', 'seg_a1', PASSAGE_A],
      ['doc_b', 'seg_b1', PASSAGE_B],
    ] as const) {
      await sql`insert into documents (id, collection_id, title, title_norm, audience_id, level) values (${doc}, ${collectionId}, ${`규정 ${doc}`}, ${doc}, 'aud_all', 0)`;
      await sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key) values (${`ver_${doc}`}, ${doc}, ${collectionId}, 'x.txt', 'txt', 1, ${doc}, ${doc})`;
      await sql`update documents set current_version_id = ${`ver_${doc}`} where id = ${doc}`;
      await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id) values (${seg}, ${doc}, ${seg}, 'article', '제1조', ${text}, 20, ${`ver_${doc}`})`;
      await sql`insert into version_segments (version_id, ordinal, segment_id, key, label) values (${`ver_${doc}`}, 1, ${seg}, '제1조', '제1조')`;
    }
    await sql`insert into topics (id, kind, name, name_norm) values ('top_duty', 'concept', '당직 보고', '당직보고')`;
    general = await store.defaultAgent();
    counter = await store.createAgent(P.presetFields(P.presetOf('counter')!, 'Counter', ''), { preset: 'counter', by });
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
  });

  it('finds the counter-passage, writes both conditions after the verifier checked them, and publishes as the policy allows', async () => {
    model.review = 'contradicted';
    const id = await proposal();
    const r = await run(id, counter);
    expect(r).toMatchObject({ outcome: 'changes_applied', why: 'approved' });
    const [p] = await sql<
      {
        status: string;
        body: string;
        evidence_document_ids: string[];
        decided_by: string | null;
        decided_by_name: string;
        decided_by_profile: string;
        review_stage: string;
      }[]
    >`
      select status, body, evidence_document_ids, decided_by, decided_by_name, decided_by_profile, review_stage from proposals where id = ${id}`;
    expect(p).toMatchObject({
      status: 'approved',
      decided_by: null,
      decided_by_name: 'Counter',
      decided_by_profile: counter.id,
      review_stage: 'reviewed',
    });
    expect(p!.body).toContain('휴일에는 주 1회 보고한다. [@seg_a1][@seg_b1]');
    expect(p!.evidence_document_ids).toEqual(['doc_a', 'doc_b']);
    const [round] = await sql<
      {
        round: number;
        outcome: string;
        reviewer_profile_id: string;
        same_sources: boolean;
        items: Array<{ outcome: string; counter: string[]; quote: string; resolved: boolean }>;
      }[]
    >`
      select round, outcome, reviewer_profile_id, same_sources, items from proposal_reviews where proposal_id = ${id} order by round`;
    expect(round).toMatchObject({ round: 1, reviewer_profile_id: counter.id, same_sources: false });
    expect(round!.items[0]).toMatchObject({ outcome: 'both_conditions', counter: ['seg_b1'], resolved: true });
    // The revision says which agent let it through.
    const [rev] = await sql<
      { meta: { approved: { agent: { id: string } } } }[]
    >`select r.meta from revisions r join articles a on a.current_revision_id = r.id where a.topic_id = 'top_duty'`;
    expect(rev!.meta.approved.agent.id).toBe(counter.id);
    // The writer is told what the review changed; the reviewer that it searched.
    const memory = await sql<
      { profile_id: string; kind: string }[]
    >`select profile_id, kind from agent_memory order by id`;
    expect(memory).toEqual(
      expect.arrayContaining([
        { profile_id: general.id, kind: 'rejected' },
        { profile_id: counter.id, kind: 'checked' },
      ]),
    );
  });

  it('shows the review to a reader of the proposal, with the counter-passage named', async () => {
    const { reviewFor } = await import('../src/review/view.ts');
    const admin = (await (
      await import('../src/auth/acl.ts')
    ).loadViewer((await sql<{ id: string }[]>`select id from users where login = 'admin'`)[0]!.id))!;
    const slot = await reviewFor(admin, 'prp_1');
    // Two rounds: the second read the fixed sentence and found nothing more.
    expect(slot).toMatchObject({
      outcome: 'changes_applied',
      rounds: 2,
      reviewer: { profile: 'Counter' },
      independence: { same_sources: false },
      stopped: null,
    });
    expect(slot!.items[0]).toMatchObject({
      counter: '휴일에는 당직 근무자가 주 1회 보고한다',
      resolved: true,
      counter_evidence: [{ segment_id: 'seg_b1', label: '제1조', document_title: '규정 doc_b' }],
    });
  });

  it('a quote not found in the passage it names is no finding', async () => {
    model.review = 'bad_quote';
    await sql`delete from agent_memory`;
    const id = await proposal('당직 근무자는 매일 오전에 보고한다.');
    const r = await run(id, counter);
    expect(r).toMatchObject({ outcome: 'passed', discarded: 1 });
  });

  describe('what a reviewer says is not in the passages is put to the verifier', () => {
    const bodyOf = async (id: string) =>
      (await sql<{ body: string }[]>`select body from proposals where id = ${id}`)[0]!.body;
    const reviewed = async (sentence: string, verdict: typeof model.verdict, says: typeof model.review) => {
      await sql`delete from agent_memory`;
      model.review = says;
      model.verdict = verdict;
      try {
        const id = await proposal(sentence);
        return { r: await run(id, counter), body: await bodyOf(id) };
      } finally {
        model.verdict = 'ok';
      }
    };

    it('and a sentence it finds the words for stands', async () => {
      const { r, body } = await reviewed('당직 근무자는 날마다 보고한다.', 'ok', 'unsupported');
      expect(r).toMatchObject({ outcome: 'passed', discarded: 1, items: 0 });
      expect(body).toContain('당직 근무자는 날마다 보고한다.');
    });

    it('a sentence its own passage contradicts is put right in the verifier’s words', async () => {
      const { r, body } = await reviewed('당직 근무자는 보고하지 않아도 된다.', 'fix', 'own_passage');
      expect(r).toMatchObject({ outcome: 'changes_applied', items: 1 });
      expect(body).toContain('당직 근무자는 매일 보고한다. [@seg_a1]');
      expect(body).not.toContain('않아도 된다');
    });

    it('and not in words that name a source that is not shown', async () => {
      const { keptAudience } = await import('../src/auth/acl.ts');
      const named = await reviewed('당직 근무자는 보고하지 않아도 된다.', 'names', 'own_passage');
      expect(named.body).toContain('「규정 doc_a」 제1조에 따라');
      await sql`update documents set audience_id = ${await keptAudience('aud_all', null)} where id = 'doc_a'`;
      try {
        const { body } = await reviewed('당직 근무자는 보고하지 않아도 된다.', 'names', 'own_passage');
        expect(body).toContain('- 당직 근무자는 매일 보고한다.[@seg_a1]');
        expect(body).not.toContain('제1조');
      } finally {
        await sql`update documents set audience_id = 'aud_all' where id = 'doc_a'`;
      }
    });

    it('a sentence neither of them finds goes', async () => {
      const { body } = await reviewed('당직 근무자는 시장에게 보고한다.', 'drop', 'unsupported');
      expect(body).not.toContain('시장에게');
    });

    it.each([
      ['당직 근무자는 매일 보고한다', 'told', true],
      ['당직 근무자는 매일 보고한다', 'guess', false],
      // Words no passage has are found nowhere, whatever they are called.
      ['당직 근무자는 매일 빠짐없이 보고한다', 'told', false],
    ])('but stays where the words it stands on are found: "%s", %s', async (quote, is, stays) => {
      model.borne = { quote, is };
      try {
        const { body } = await reviewed('매일 보고하는 것은 당직 근무자이다.', 'drop', 'unsupported');
        expect(body.includes('매일 보고하는 것은')).toBe(stays);
      } finally {
        model.borne = null;
      }
    });

    it.each(['fails', 'silent'] as const)(
      'and nothing is changed on the reviewer’s word alone when the verifier %s',
      async (verdict) => {
        const { r, body } = await reviewed('당직 근무자는 하루 한 번 보고한다.', verdict, 'unsupported');
        expect(r).toMatchObject({ outcome: 'held' });
        expect(body).toContain('하루 한 번 보고한다.');
      },
    );
  });

  it('under "always a person", a passed review publishes nothing', async () => {
    model.review = 'nothing';
    await settings.setSetting(settings.IMPORTANT_PUBLISH_KEY, 'person', null);
    try {
      const id = await proposal('당직 근무자는 매일 저녁에 보고한다.');
      expect(await run(id, counter)).toMatchObject({ outcome: 'passed', published: null, why: 'policy:important' });
      expect((await sql<{ status: string }[]>`select status from proposals where id = ${id}`)[0]!.status).toBe(
        'pending',
      );
    } finally {
      await settings.setSetting(settings.IMPORTANT_PUBLISH_KEY, 'self', null);
    }
  });

  it('a passed review does not publish what the verifier sent to a person', async () => {
    model.review = 'nothing';
    const id = await proposal('당직 근무자는 매일 저녁에 보고한다.', [{ type: 'claims_held', count: 5 }]);
    expect(await run(id, counter)).toMatchObject({ outcome: 'passed', published: null, why: 'policy:person' });
    expect((await sql<{ status: string }[]>`select status from proposals where id = ${id}`)[0]!.status).toBe('pending');
  });

  it('the same claim disputed again after a review settled it goes to a person', async () => {
    model.review = 'contradicted';
    await sql`delete from agent_memory`;
    await run(await proposal(), counter);
    // The writer brings the sentence back; the reviewer disputes it again.
    const again = await proposal();
    expect(await run(again, counter)).toMatchObject({
      outcome: 'ask_person',
      stopped: 'repeat_dispute',
      published: null,
    });
    expect(
      (
        await sql<
          { review_stage: string; status: string }[]
        >`select review_stage, status from proposals where id = ${again}`
      )[0],
    ).toEqual({ review_stage: 'held', status: 'pending' });
  });

  it('an agent never reviews its own work', async () => {
    const before = model.reviews;
    const id = await proposal('당직 근무자는 매주 보고한다.');
    expect(await run(id, general)).toMatchObject({ outcome: 'unreviewed' });
    expect(model.reviews).toBe(before);
    expect(
      (
        await sql<
          { review_stage: string; status: string }[]
        >`select review_stage, status from proposals where id = ${id}`
      )[0],
    ).toEqual({ review_stage: 'held', status: 'pending' });
  });

  it('a trial reviews the same proposal as the agent would, and writes nothing', async () => {
    model.review = 'contradicted';
    const id = await proposal('당직 근무자는 매일 두 번 보고한다.');
    const before =
      await sql`select (select count(*) from proposal_reviews)::int as reviews, (select count(*) from agent_memory)::int as memory`;
    const trial = await import('../src/agents/trial.ts');
    const t = await trial.startTrial({
      sample: { kind: 'proposal', proposal_id: id },
      profileIds: [counter.id, general.id],
      by,
      required_audiences: ['aud_all'],
      level: 0,
    });
    expect(t.estimate.tokens).toBeGreaterThan(0);
    // No call of the verifier's model reported a cost here: the estimate says it does not know.
    expect(t.estimate).toMatchObject({ usd: null, basis: 'unknown' });
    const [task] = await sql<{ id: string }[]>`select id::text from tasks where kind = 'trial' and key = ${t.id}`;
    await trial.trialTask({ trial: t.id }, { id: task!.id });
    const [row] = await sql<
      { status: string; results: Array<Record<string, unknown>> }[]
    >`select status, results from agent_trials where id = ${t.id}`;
    expect(row!.status).toBe('done');
    expect(row!.results.find((x) => x.profile_id === counter.id)).toMatchObject({ outcome: 'changes_applied' });
    expect(row!.results.find((x) => x.profile_id === general.id)).toMatchObject({ skipped: 'own_work' });
    expect(
      await sql`select (select count(*) from proposal_reviews)::int as reviews, (select count(*) from agent_memory)::int as memory`,
    ).toEqual(before);
    expect(
      (await sql<{ status: string; body: string }[]>`select status, body from proposals where id = ${id}`)[0],
    ).toMatchObject({ status: 'pending', body: expect.not.stringContaining('[@seg_b1]') });
  });

  it('publishes the links and the record of lines of the text the review left, not of the text it replaced', async () => {
    model.review = 'contradicted';
    await sql`delete from agent_memory`;
    const sentence = '[[당직 근무자]]는 매일 보고한다.';
    const id = await proposal(sentence);
    const { lineKey } = await import('../src/compile/human.ts');
    const [page] = await sql<
      { current_revision_id: string }[]
    >`select current_revision_id from articles where topic_id = 'top_duty' and variant_key = 'aud_all'`;
    // Written over the page as it is now, linking a name and crediting a person with the line the review rewrites.
    await sql`
      update proposals set base_revision_id = ${page!.current_revision_id},
                           links = ${sql.json([{ target: '당직 근무자', display: '당직 근무자', topicId: 'top_officer' }] as never)},
                           meta = ${sql.json({ categories: ['근무'], human: { lines: [{ h: lineKey(`- ${sentence} [@seg_a1]`), by: 'editor', seq: 1 }] } } as never)}
      where id = ${id}`;
    expect(await run(id, counter)).toMatchObject({ outcome: 'changes_applied', why: 'approved' });
    const [p] = await sql<
      { body: string; links: unknown[]; meta: Record<string, unknown> }[]
    >`select body, links, meta from proposals where id = ${id}`;
    // Still a list item; the name it linked is no longer in it, and the line is no longer the person's.
    expect(p!.body).toContain('- 당직 근무자는 평일에는 매일');
    expect(p).toMatchObject({ links: [], meta: { categories: ['근무'] } });
    expect(p!.meta).not.toHaveProperty('human');
    const [rev] = await sql<
      { meta: Record<string, unknown> }[]
    >`select r.meta from revisions r join articles a on a.current_revision_id = r.id where a.topic_id = 'top_duty'`;
    expect(rev!.meta).toMatchObject({ categories: ['근무'], approved: { proposal_id: id } });
    expect(rev!.meta).not.toHaveProperty('human');
    expect(
      await sql`select l.target_text from links l join articles a on a.id = l.from_article_id where a.topic_id = 'top_duty'`,
    ).toEqual([]);
  });

  it('queues a review already meant for its reviewer: no runner can see it unassigned', async () => {
    const gate = await import('../src/review/gate.ts');
    const id = await proposal('당직 근무자는 매일 아침에 보고한다.');
    await sql`update proposals set review_stage = 'none' where id = ${id}`;
    // The step that names the reviewer is slowed down, so that another connection can look in between.
    await sql.unsafe(
      `create function test_slow_assign() returns trigger language plpgsql as $$ begin perform pg_sleep(0.6); return new; end $$`,
    );
    await sql.unsafe(
      `create trigger test_slow_assign before update of for_profile on tasks for each row execute function test_slow_assign()`,
    );
    try {
      const queued = gate.queueReview(id, counter);
      await new Promise((r) => setTimeout(r, 250));
      // What a runner's claim would find meanwhile, from its own connection: nothing yet.
      const seen = await sql`select for_profile from tasks where kind = 'review' and key = ${id} and status = 'queued'`;
      const stage = (await sql<{ review_stage: string }[]>`select review_stage from proposals where id = ${id}`)[0]!
        .review_stage;
      await queued;
      expect({ seen: [...seen], stage }).toEqual({ seen: [], stage: 'none' });
    } finally {
      await sql.unsafe('drop trigger if exists test_slow_assign on tasks');
      await sql.unsafe('drop function if exists test_slow_assign()');
    }
    expect(
      await sql`select for_profile from tasks where kind = 'review' and key = ${id} and status = 'queued'`,
    ).toEqual([{ for_profile: counter.id }]);
    expect(
      (await sql<{ review_stage: string }[]>`select review_stage from proposals where id = ${id}`)[0]!.review_stage,
    ).toBe('in_review');
  });
});
