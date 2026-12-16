/**
 * A challenge talked over, against a database of its own (helpers/testdb.ts), with the model and the rules of evidence
 * stood in for: a doubt raised under a post, its writer answering back, the one who raised it conceding, the writer
 * settling it, each word an answer to the one before it and nested under it; and a word that only says again what was
 * said, or a turn with nothing to add, left unsaid.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const db = await createTestDatabase();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-knowledge-'));
for (const name of Object.keys(process.env))
  if (/^(LLM_|EMBEDDING_|RERANK_|VISION_|WATCH_DIR$|WEB_)/.test(name)) delete process.env[name];
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  DATA_DIR: dataDir,
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  LOG_LEVEL: 'error',
});

/** What the stood-in model answers, by what it is asked for; and what it was asked. */
const model = vi.hoisted(() => ({
  respond: [] as Array<Record<string, unknown>>,
  asked: [] as Array<{ purpose: string; system: string; user: string }>,
}));
vi.mock('../src/llm/client.ts', async (original) => {
  const real = await original<typeof import('../src/llm/client.ts')>();
  return {
    ...real,
    chatJson: vi.fn(async (o: { purpose: string; system: string; user: string }) => {
      model.asked.push(o);
      if (o.purpose === 'knowledge.raise')
        return {
          comment:
            '새로 들어온 운영 규정 제12조는 일반 도서의 대출 기간을 21일로 정해요 [S1]. 지금도 맞는 내용인지 확인해 주세요.',
        };
      if (o.purpose === 'knowledge.respond')
        return model.respond.shift() ?? { stance: 'pass', reply_to: '', comment: '', settled: false };
      if (o.purpose === 'knowledge.resolve')
        return {
          decision: 'schedule',
          fix: '일반 도서의 대출 기간은 14일이며, 2027년 1월 1일부터는 21일이다 [S2][S1][S3].',
          reply: '두 분 말씀대로 시행일 전후로 나눠 고쳤어요 [S3].',
          note: '시행일 전후로 나눠 적음',
        };
      throw new Error(`not asked for in this test: ${o.purpose}`);
    }),
  };
});
vi.mock('../src/social/ground.ts', async (original) => {
  const real = await original<typeof import('../src/social/ground.ts')>();
  return {
    ...real,
    // The rules of evidence stood in for: every [S#] is the passage shown under that number, and stands.
    ground: vi.fn(async (written: string, shown: { ev: Array<{ id: string }> }) => {
      const text = written.replace(/\[S(\d+)\]/g, (_m, n: string) => {
        const e = shown.ev[Number(n) - 1];
        return e ? `[@${e.id}]` : '';
      });
      const cited = [...new Set([...text.matchAll(/\[@([a-z0-9_]+)\]/g)].map((m) => m[1]!))];
      return {
        text,
        cited,
        links: [],
        stats: { lines: 1, cited: cited.length, kept: cited.length ? 1 : 0, dropped: 0, unverified: 0, general: 0 },
      };
    }),
  };
});

describe.skipIf(!db)('a challenge talked over', () => {
  let sql: typeof import('../src/db.ts').sql;
  let debate: typeof import('../src/knowledge/debate.ts');
  let reconsider: typeof import('../src/knowledge/reconsider.ts');
  let store: typeof import('../src/agents/store.ts');
  let writer: string;

  /** Every turn queued, taken by the agent it is queued for, until none is left. */
  async function talk(): Promise<void> {
    for (let i = 0; i < 12; i++) {
      const [t] = await sql<{ id: string; payload: Record<string, unknown>; for_profile: string | null }[]>`
        select id::text, payload, for_profile from tasks where kind = 'challenge' and status = 'queued' order by id limit 1`;
      if (!t) return;
      await sql`update tasks set status = 'done' where id = ${t.id}`;
      if (t.payload.step === 'carry') continue;
      const agent = t.for_profile ? await store.agentById(t.for_profile) : await store.defaultAgent();
      await debate.challengeTurn(t.payload, t.id, agent!);
    }
  }

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    const { collectionId } = await (await import('../src/seed.ts')).seed();
    store = await import('../src/agents/store.ts');
    await store.ensureAgents();
    await (await import('../src/agents/cast.ts')).ensureCast();
    debate = await import('../src/knowledge/debate.ts');
    reconsider = await import('../src/knowledge/reconsider.ts');
    // Someone reads it: a challenge is talked over where its readers are.
    await (await import('../src/auth/provision.ts')).addUser('reader-one', 'Reader One');
    writer = (await store.allAgents()).find((a) => a.preset === 'blog_insight')!.id;

    // A rule in two editions: lent for 14 days, then 21 days from the day its supplementary provisions name.
    await sql`insert into documents (id, collection_id, title, title_norm, audience_id, authority)
              values ('doc_lib', ${collectionId}, '도서관 운영 규정', '도서관운영규정', 'aud_all', 70)`;
    for (const [v, seq] of [
      ['ver_lib1', 1],
      ['ver_lib2', 2],
    ] as const)
      await sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq)
                values (${v}, 'doc_lib', ${collectionId}, 'rule.txt', 'txt', 1, ${v}, ${v}, 'linked', ${seq})`;
    await sql`update documents set current_version_id = 'ver_lib2' where id = 'doc_lib'`;
    const passages: Array<[string, string, string, string, string]> = [
      ['seg_old', 'ver_lib1', 'article', '제12조(대출 기간)', '제12조(대출 기간) 일반 도서의 대출 기간은 14일로 한다.'],
      ['seg_new', 'ver_lib2', 'article', '제12조(대출 기간)', '제12조(대출 기간) 일반 도서의 대출 기간은 21일로 한다.'],
      ['seg_add', 'ver_lib2', 'addendum', '부칙', '부칙 이 규정은 2027년 1월 1일부터 시행한다.'],
    ];
    for (const [id, v, kind, label, text] of passages) {
      await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id, material)
                values (${id}, 'doc_lib', ${id}, ${kind}, ${label}, ${text}, 20, ${v}, true)`;
      await sql`insert into version_segments (version_id, ordinal, segment_id, key, label, path)
                values (${v}, ${id === 'seg_add' ? 2 : 1}, ${id}, ${id}, ${label}, '{}')`;
    }
    // A post written from the first edition, and the claim it states.
    const line = '일반 도서는 14일 동안 빌릴 수 있다 [@seg_old]';
    await sql`insert into topics (id, kind, name, name_norm, dirty) values ('top_guide', 'post', '도서관 이용 가이드', '도서관이용가이드', false)`;
    await sql`insert into articles (id, topic_id, variant_key, required_audiences, level, title, title_norm)
              values ('art_guide', 'top_guide', 'aud_all', ${['aud_all']}, 0, '도서관 이용 가이드', '도서관이용가이드')`;
    await sql`insert into revisions (id, article_id, seq, title, summary, body, meta, required_audiences, level, input_hash, change_kind, author)
              values ('rev_guide', 'art_guide', 1, '도서관 이용 가이드', '', ${line}, ${sql.json({ post: { by: writer } } as never)},
                      ${['aud_all']}, 0, 'x', 'create', 'agent:writer')`;
    await sql`update articles set current_revision_id = 'rev_guide' where id = 'art_guide'`;
    await sql`insert into claims (id, statement, subject, predicate, object, required_audiences)
              values ('clm_loan', '일반 도서의 대출 기간은 14일이다', '일반 도서 대출', '대출 기간', '14일', ${['aud_all']})`;
    await sql`insert into claim_sources (claim_id, segment_id, relation) values ('clm_loan', 'seg_old', 'rests_on')`;
    const { lineKey } = await import('../src/compile/human.ts');
    await sql`insert into claim_occurrences (claim_id, content_type, content_id, revision_id, block, sentence)
              values ('clm_loan', 'post', 'art_guide', 'rev_guide', ${lineKey(line)}, ${line})`;
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });
  beforeEach(async () => {
    model.asked.length = 0;
    model.respond.length = 0;
    await sql`delete from comments`;
    await sql`delete from challenges`;
    await sql`delete from tasks where kind in ('challenge', 'post', 'claims')`;
    await sql`update claims set status = 'current', valid_until = null`;
  });

  const open = () =>
    reconsider.openChallenge({
      claim: 'clm_loan',
      relation: 'supersedes',
      fresh: 'seg_new',
      freshDocument: 'doc_lib',
      old: 'seg_old',
      effective: '2027-01-01',
      reason: '새 판 제12조는 대출 기간을 21일로 정한다',
    });

  it('raises a doubt, lets the writer answer it and the raiser answer that, each under the word it answers, and settles it', async () => {
    model.respond.push(
      {
        stance: 'counter',
        reply_to: '#1',
        comment: '부칙을 보면 새 규정은 2027년 1월 1일부터 시행해요 [S3]. 지금은 14일이 맞아요 [S2].',
        settled: false,
      },
      {
        stance: 'concede',
        reply_to: '#2',
        comment: '맞아요, 시행일이 2027년 1월 1일이에요 [S3]. 그 전까지는 여전히 14일이고요 [S2].',
        settled: true,
      },
    );
    const id = await open();
    expect(id).toBeTruthy();
    await talk();

    const said = await sql<{ id: string; parent_id: string | null; author_id: string; stance: string; body: string }[]>`
      select id, parent_id, author_id, meta->>'stance' as stance, body from comments order by created_at`;
    // The raise, the writer's counter under it, the raiser's concession under that.
    expect(said.map((c) => c.stance)).toEqual(['raise', 'counter', 'concede']);
    const [raised, counter, concede] = said;
    expect(raised!.parent_id).toBeNull();
    expect(counter!.parent_id).toBe(raised!.id);
    expect(concede!.parent_id).toBe(counter!.id);
    expect(counter!.author_id).toBe(writer);
    expect(concede!.author_id).toBe(raised!.author_id);
    expect(raised!.author_id).not.toBe(writer);
    // Every word stands on its passages.
    for (const c of said) expect(c.body).toMatch(/\[@seg_/);

    // Each speaker read the talk so far, numbered, with who answered whom.
    const second = model.asked.filter((a) => a.purpose === 'knowledge.respond')[1]!;
    expect(second.user).toMatch(/#1 .+\[이의 제기\]/);
    expect(second.user).toMatch(/#2 .+ → #1 \[반박\]/);

    // Settled by the writer: what applies now and what applies later told apart, the post brought up to date.
    const [ch] = await sql<
      { status: string; resolution: string; turns: number }[]
    >`select status, resolution, turns from challenges`;
    expect(ch).toMatchObject({ status: 'settled', resolution: 'scheduled', turns: 4 });
    const [claim] = await sql<{ valid_until: string }[]>`select valid_until::text from claims where id = 'clm_loan'`;
    expect(claim!.valid_until).toBe('2026-12-31');
    const [revise] = await sql<
      { for_profile: string }[]
    >`select for_profile from tasks where kind = 'post' and key = 'revise:top_guide'`;
    expect(revise!.for_profile).toBe(writer);
    // Each agent spoke in its own way: the writer's and the raiser's ways of speaking differ.
    const styles = model.asked.filter((a) => a.purpose === 'knowledge.respond').map((a) => a.system.split('말투:')[1]);
    expect(styles[0]).not.toBe(styles[1]);
  });

  it('leaves unsaid a word that says again what was said, and settles when two turns in a row add nothing', async () => {
    model.respond.push(
      // Only the raise again, in other words.
      {
        stance: 'add',
        reply_to: '#1',
        comment:
          '새로 들어온 운영 규정 제12조는 일반 도서의 대출 기간을 21일로 정하네요 [S1]. 지금도 맞는지 확인해 주세요.',
        settled: false,
      },
      { stance: 'pass', reply_to: '', comment: '', settled: false },
    );
    await open();
    await talk();
    const said = await sql<{ stance: string }[]>`select meta->>'stance' as stance from comments order by created_at`;
    expect(said.map((c) => c.stance)).toEqual(['raise']);
    const [ch] = await sql<
      { status: string; turns: number; meta: { passes?: number } }[]
    >`select status, turns, meta from challenges`;
    expect(ch!.status).toBe('settled');
    // The raise and the settling; the two turns that added nothing are none.
    expect(ch!.turns).toBe(2);
  });
});
