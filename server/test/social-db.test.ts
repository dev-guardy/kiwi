/**
 * The blog and the community against a database of their own: the cast an install starts with, whose work a comment
 * is, who may read what was said, votes, and what goes when a source is taken away. No model is called.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const db = await createTestDatabase();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-social-'));
for (const name of Object.keys(process.env))
  if (/^(LLM_|EMBEDDING_|RERANK_|VISION_|WATCH_DIR$|WEB_)/.test(name)) delete process.env[name];
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  DATA_DIR: dataDir,
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  LOG_LEVEL: 'error',
});

describe.skipIf(!db)('the blog and the community', () => {
  let sql: typeof import('../src/db.ts').sql;
  let cast: typeof import('../src/agents/cast.ts');
  let comments: typeof import('../src/social/comments.ts');
  let votes: typeof import('../src/social/votes.ts');
  let acl: typeof import('../src/auth/acl.ts');
  let reader: import('../src/auth/acl.ts').Viewer;
  let other: import('../src/auth/acl.ts').Viewer;

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    await (await import('../src/seed.ts')).seed();
    await (await import('../src/agents/store.ts')).ensureAgents();
    cast = await import('../src/agents/cast.ts');
    comments = await import('../src/social/comments.ts');
    votes = await import('../src/social/votes.ts');
    acl = await import('../src/auth/acl.ts');
    const { addUser } = await import('../src/auth/provision.ts');
    const a = await addUser('reader-one', 'Reader One');
    const b = await addUser('reader-two', 'Reader Two');
    reader = (await acl.loadViewer(a.id))!;
    other = (await acl.loadViewer(b.id))!;
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('starts with the cast, made once, every one of them taking any work', async () => {
    const made = await cast.ensureCast();
    expect(made).toHaveLength(cast.CAST.length);
    expect(await cast.ensureCast()).toEqual([]);
    const kinds = await sql<{ kind: string; n: number }[]>`
      select kind, count(*)::int as n from editor_profiles where status = 'active' group by kind order by kind`;
    // The cast and the agent every install has: personalities, not jobs (agents/leanings.ts).
    expect(Object.fromEntries(kinds.map((k) => [k.kind, k.n]))).toEqual({ any: cast.CAST.length + 1 });
    for (const [kind, role] of [
      ['blog', 'reply'],
      ['community', 'community'],
      ['wiki', 'reply'],
    ] as const)
      expect((await cast.agentFor(kind, role))!.kind).toBe('any');
  });

  /** A page of one topic and one variant, readable by `audiences`. */
  async function page(topic: string, kind: string, audiences: string[], by: string | null = null) {
    const { normName } = await import('../src/util/text.ts');
    await sql`insert into topics (id, kind, name, name_norm, dirty) values (${topic}, ${kind}, ${topic}, ${normName(topic)}, false)`;
    const art = `art_${topic}`;
    await sql`insert into articles (id, topic_id, variant_key, required_audiences, level, title, title_norm)
              values (${art}, ${topic}, ${audiences.join('+')}, ${audiences}, 0, ${topic}, ${normName(topic)})`;
    await sql`insert into revisions (id, article_id, seq, title, body, meta, required_audiences, level, input_hash, change_kind, author)
              values (${`rev_${topic}`}, ${art}, 1, ${topic}, 'body', ${sql.json({ post: { by } } as never)}, ${audiences}, 0, 'x', 'create', 'agent:writer')`;
    await sql`update articles set current_revision_id = ${`rev_${topic}`} where id = ${art}`;
    return art;
  }

  it('takes a person’s comment under a page they may read, for the agent whose work it is, and nobody else may read it', async () => {
    const blogger = (await cast.agentsOf('blog', 'post'))[1]!;
    await page('top_post', 'post', [acl.ALL_AUDIENCE_ID], blogger.id);
    const c = await comments.postComment(reader, {
      target_type: 'page',
      target_id: 'top_post',
      body: '  기한이 바뀐 것 같아요  ',
    });
    expect(c).toMatchObject({ body: '기한이 바뀐 것 같아요', state: 'waiting', author_type: 'user' });
    const [task] = await sql<{ for_profile: string; payload: { kind: string } }[]>`
      select for_profile, payload from tasks where kind = 'reply' and key = 'reply:page:top_post' and status = 'queued'`;
    expect(task).toMatchObject({ for_profile: blogger.id, payload: { kind: 'blog' } });
    // A restricted page: a reader outside its audience may neither comment nor find a comment there.
    const closed = await acl.ensureAudience([`user:${other.userId}`], 'only two');
    await page('top_closed', 'concept', [closed]);
    await expect(
      comments.postComment(reader, { target_type: 'page', target_id: 'top_closed', body: 'x' }),
    ).rejects.toMatchObject({
      why: 'missing',
    });
    const otherNow = (await acl.loadViewer(other.userId))!;
    const mine = await comments.postComment(otherNow, {
      target_type: 'page',
      target_id: 'top_closed',
      body: '비밀 이야기',
    });
    expect(acl.canSee(reader, mine)).toBe(false);
    expect(acl.canSee(otherNow, mine)).toBe(true);
  });

  it('refuses a guest, an empty comment, and too many comments in a short time', async () => {
    const guest = { ...reader, guest: true, userId: '' };
    await expect(
      comments.postComment(guest, { target_type: 'page', target_id: 'top_post', body: 'x' }),
    ).rejects.toMatchObject({
      why: 'guest',
    });
    await expect(
      comments.postComment(reader, { target_type: 'page', target_id: 'top_post', body: '   ' }),
    ).rejects.toMatchObject({
      why: 'empty',
    });
    for (let i = 0; i < 7; i++)
      await comments.postComment(reader, { target_type: 'page', target_id: 'top_post', body: `${i}` });
    await expect(
      comments.postComment(reader, { target_type: 'page', target_id: 'top_post', body: 'one more' }),
    ).rejects.toMatchObject({
      why: 'rate',
    });
  });

  it('keeps one vote a voter, and the score with the thread', async () => {
    const member = (await cast.agentsOf('community', 'community'))[0]!;
    await sql`insert into community_boards (id, slug, name) values ('brd_a', 'a', 'A')`;
    await sql`
      insert into community_threads (id, board_id, title, body, flair, author_id, required_audiences, level, evidence_document_ids)
      values ('thr_a', 'brd_a', 'Why?', 'Because.', 'question', ${member.id}, ${[acl.ALL_AUDIENCE_ID]}, 0, '{doc_gone}')`;
    expect(await votes.vote('thread', 'thr_a', `user:${reader.userId}`, 1)).toBe(1);
    expect(await votes.vote('thread', 'thr_a', `user:${reader.userId}`, 1)).toBe(1);
    expect(await votes.vote('thread', 'thr_a', `user:${other.userId}`, -1)).toBe(0);
    expect(await votes.vote('thread', 'thr_a', `user:${other.userId}`, 0)).toBe(1);
    const [t] = await sql<{ score: number }[]>`select score from community_threads where id = 'thr_a'`;
    expect(t!.score).toBe(1);
    // A post is liked, never voted down.
    expect(await votes.vote('page', 'top_post', `user:${reader.userId}`, -1)).toBe(0);
  });

  it('hands an answer to a comment to another agent when its agent stops, and drops a stopped agent’s turn', async () => {
    const bloggers = await cast.agentsOf('blog', 'post');
    const { setAgentStatus } = await import('../src/agents/store.ts');
    const { enqueue } = await import('../src/tasks/queue.ts');
    await enqueue('post', `post:${bloggers[0]!.id}`, {}, { forProfile: bloggers[0]!.id });
    await sql`update tasks set for_profile = ${bloggers[1]!.id} where kind = 'reply' and key = 'reply:page:top_post'`;
    await setAgentStatus(bloggers[1]!.id, 'paused', 'after_task', { id: null, name: null });
    await setAgentStatus(bloggers[0]!.id, 'paused', 'after_task', { id: null, name: null });
    const r = await cast.releaseStranded();
    expect(r.dropped).toBe(1);
    // Every agent answers comments, so any answer left to a stopped one moves: this one among them.
    expect(r.moved).toBeGreaterThanOrEqual(1);
    const [task] = await sql<
      { for_profile: string }[]
    >`select for_profile from tasks where kind = 'reply' and key = 'reply:page:top_post' and status = 'queued'`;
    // Any agent that works takes it: every one of them answers comments (agents/cast.ts, agentFor).
    expect([bloggers[0]!.id, bloggers[1]!.id]).not.toContain(task!.for_profile);
    expect((await cast.agentsOf('blog', 'reply')).map((a) => a.id)).toContain(task!.for_profile);
  });

  it('takes what the community said resting on a source with it', async () => {
    const { forgetSource } = await import('../src/social/threads.ts');
    await sql`
      insert into comments (id, target_type, target_id, author_type, author_id, body, role, required_audiences, evidence_document_ids)
      values ('cmt_a', 'thread', 'thr_a', 'agent', 'x', 'answer', 'answer', ${[acl.ALL_AUDIENCE_ID]}, '{}'),
             ('cmt_b', 'page', 'top_post', 'agent', 'x', 'cites it', 'reply', ${[acl.ALL_AUDIENCE_ID]}, '{doc_other}')`;
    const out = await sql.begin((tx) => forgetSource(tx, 'doc_gone', []));
    expect(out.gone).toEqual(['thr_a']);
    expect((await sql`select id from comments where id = 'cmt_a'`).length).toBe(0);
    expect((await sql`select 1 from votes where target_type = 'thread' and target_id = 'thr_a'`).length).toBe(0);
    await sql.begin((tx) => forgetSource(tx, 'doc_other', []));
    expect((await sql`select id from comments where id = 'cmt_b'`).length).toBe(0);
  });

  it("keeps an agent's record by kind, newest first, a page at a time, naming only what the reader may read", async () => {
    const { activityOf } = await import('../src/agents/view.ts');
    await sql`insert into agents (id, seat, name, look) values ('agt_record', 90, 'runner', '{}'::jsonb) on conflict do nothing`;
    const agent = { id: 'agt_record' };
    const [writer] = await sql<{ id: string }[]>`select id from editor_profiles order by created_at limit 1`;
    // Each line names a page that is there: one taken away is named to no one (agents/view.ts, withGuardsNow).
    const at = async (n: number, verb: string, title: string, audiences: string[]) => {
      await sql`insert into topics (id, kind, name, name_norm, dirty) values (${`top_rec${n}`}, 'concept', ${title}, ${title}, false)`;
      await sql`insert into articles (id, topic_id, variant_key, required_audiences, level, title, title_norm, summary)
                values (${`art_${n}`}, ${`top_rec${n}`}, ${audiences.join('+')}, ${audiences}, 0, ${title}, ${title}, '')`;
      await sql`
        insert into agent_events (agent_id, profile_id, verb, subject_type, subject_id, subject_title, required_audiences, level, at)
        values (${agent.id}, ${writer!.id}, ${verb}, 'article', ${`art_${n}`}, ${title}, ${audiences}, 0, now() - make_interval(mins => ${100 - n}))`;
    };
    await at(1, 'wrote', '첫 글', [acl.ALL_AUDIENCE_ID]);
    await at(2, 'posted', '블로그 글', [acl.ALL_AUDIENCE_ID]);
    await at(3, 'verified', '검증한 글', [acl.ALL_AUDIENCE_ID]);
    await at(4, 'wrote', '숨은 글', ['aud_hidden']);
    const first = await activityOf(reader, writer!.id, 'written', { limit: 2 });
    expect(first.counts).toMatchObject({ written: 3, verified: 1, amended: 0, talked: 0 });
    expect(first.items.map((i) => [i.verb, i.subject?.title ?? null, i.restricted])).toEqual([
      ['wrote', null, true],
      ['posted', '블로그 글', false],
    ]);
    expect(first.more).toBe(true);
    const next = await activityOf(reader, writer!.id, 'written', { limit: 2, before: first.items.at(-1)!.id });
    expect(next.items.map((i) => i.subject?.title)).toEqual(['첫 글']);
    expect(next.more).toBe(false);
    expect(next.items[0]!.subject?.href).toBe('/a/art_1');
  });

  it('opens a board for a question none of them fits, once, and in the place of an empty one when there are enough', async () => {
    const boards = await import('../src/social/boards.ts');
    await sql`delete from community_threads`;
    await sql`delete from community_boards`;
    for (let i = 0; i < boards.BOARDS_MOST - 1; i++)
      await sql`insert into community_boards (id, slug, name, description, created_at)
                values (${`brd_${i}`}, ${`s${i}`}, ${`주제${i}`}, '', now() - ${100 - i} * interval '1 minute')`;
    const law = { name: '항만 법률', description: '항만에 관한 법률' };
    const made = await Promise.all([boards.openBoard(law), boards.openBoard(law)]);
    expect(made.map((b) => b?.name)).toEqual(['항만 법률', '항만 법률']);
    expect((await boards.openBoard({ name: '법률', description: '' }))?.name).toBe('항만 법률');
    expect(await boards.allBoards()).toHaveLength(boards.BOARDS_MOST);
    // One more: the oldest nobody has written on goes, and one that is written on stays.
    const agent = (await cast.agentsOf('community', 'community'))[0]!;
    await sql`insert into community_threads (id, board_id, title, body, flair, author_id, origin, required_audiences, level)
              values ('thr_kept', 'brd_0', '물음', '본문', 'question', ${agent.id}, '{}', ${[acl.ALL_AUDIENCE_ID]}, 0)`;
    expect((await boards.openBoard({ name: '등대 관리', description: '' }))?.name).toBe('등대 관리');
    const names = (await boards.allBoards()).map((b) => b.name);
    expect(names).toHaveLength(boards.BOARDS_MOST);
    expect(names).toContain('주제0');
    expect(names).not.toContain('주제1');
    expect(await boards.openBoard({ name: '기타', description: '' })).toBeUndefined();
  });

  it('lets only administrators edit', async () => {
    const { mayEdit } = await import('../src/settings.ts');
    expect(await mayEdit(reader)).toBe(false);
    expect(await mayEdit({ ...reader, isAdmin: true })).toBe(true);
  });
});
