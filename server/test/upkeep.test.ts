/**
 * The recurring jobs cost what changed, not what the wiki holds: finished tasks are cleared and
 * still counted, links are brought up to date from the pages that changed, the walk through
 * pages of an older recipe remembers where it is, and the names of concepts are read once.
 *
 * Against a database of its own (helpers/testdb.ts), skipped when no server answers. No model
 * and no search index are used.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });
// What is tested here is how the names are read, not whether a mention is about its concept
// (compile/mention-gate.ts, which asks a model about mentions from other subjects): every find is taken.
vi.mock('../src/compile/mention-gate.ts', () => ({
  admitMentions: async (found: Array<{ topicId: string; documentId: string; segmentIds: string[] }>) =>
    new Map(found.map((m) => [`${m.topicId}\n${m.documentId}`, m.segmentIds])),
  subjectsApart: async () => false,
}));

const db = await createTestDatabase();
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  LLM_MODEL: 'writer-a',
  LLM_BASE_URL: 'http://127.0.0.1:1',
});

describe.skipIf(!db)('upkeep at scale', () => {
  let sql: typeof import('../src/db.ts').sql;
  let retention: typeof import('../src/tasks/retention.ts');
  let links: typeof import('../src/compile/links.ts');
  let patrol: typeof import('../src/compile/patrol.ts');
  let mentions: typeof import('../src/compile/mentions.ts');
  let prompts: typeof import('../src/compile/prompts.ts');
  let config: typeof import('../src/config.ts').config;

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    await assertThrowaway(dbm.sql);
    await dbm.migrate();
    sql = dbm.sql;
    retention = await import('../src/tasks/retention.ts');
    links = await import('../src/compile/links.ts');
    patrol = await import('../src/compile/patrol.ts');
    mentions = await import('../src/compile/mentions.ts');
    prompts = await import('../src/compile/prompts.ts');
    config = (await import('../src/config.ts')).config;
    await sql`insert into audiences (id, key, name, principals) values ('aud_all', 'all', 'Everyone', '{all}') on conflict do nothing`;
    await sql`insert into collections (id, name, audience_id) values ('col_1', 'Rules', 'aud_all') on conflict do nothing`;
  });
  afterAll(async () => {
    await sql?.end();
    await db?.drop();
  });

  const wipe = async () => {
    await sql`delete from tasks`;
    await sql`delete from task_totals`;
    await sql`delete from job_state`;
    await sql`delete from popularity`;
    await sql`delete from documents`;
    await sql`delete from topics`;
  };

  /** A published page of its own topic, written under `recipe`. */
  const page = async (
    id: string,
    title: string,
    o: { recipe?: string; model?: string; names?: string[]; human?: boolean; kind?: string } = {},
  ) => {
    const norm = title.replace(/\s/g, '');
    await sql`insert into topics (id, kind, name, name_norm, dirty) values (${`top_${id}`}, ${o.kind ?? 'section'}, ${title}, ${norm}, false)`;
    await sql`insert into articles (id, topic_id, variant_key, required_audiences, title, title_norm, current_revision_id) values (${`art_${id}`}, ${`top_${id}`}, 'all', '{aud_all}', ${title}, ${norm}, ${`rev_${id}`})`;
    await sql`
      insert into revisions (id, article_id, seq, title, body, meta, required_audiences, input_hash, change_kind, author, stats)
      values (${`rev_${id}`}, ${`art_${id}`}, 1, ${title}, 'text', ${sql.json(o.human ? { human: { lines: [] } } : {})}, '{aud_all}', 'h', 'created', 'agent',
              ${sql.json({ prompt_version: o.recipe ?? prompts.promptVersion(o.kind ?? 'section'), model: o.model ?? 'writer-a' })})`;
    for (const name of [title, ...(o.names ?? [])]) {
      await sql`insert into article_names (article_id, name, norm, kind) values (${`art_${id}`}, ${name}, ${name.replace(/\s/g, '')}, ${name === title ? 'title' : 'alias'})`;
    }
  };
  const link = (from: string, target: string) =>
    sql`insert into links (from_article_id, target_norm, target_text) values (${`art_${from}`}, ${target}, ${target})`;
  const target = async (from: string, name: string) =>
    (
      await sql<
        { to_topic_id: string | null }[]
      >`select to_topic_id from links where from_article_id = ${`art_${from}`} and target_norm = ${name}`
    )[0]?.to_topic_id ?? null;
  const inlinks = async (id: string) =>
    (await sql<{ inlinks: number }[]>`select inlinks from articles where id = ${`art_${id}`}`)[0]!.inlinks;

  it('clears finished tasks past keeping and still counts them', async () => {
    await wipe();
    const task = (kind: string, key: string, status: string, daysAgo: number) =>
      sql`insert into tasks (kind, key, status, started_at, finished_at) values (${kind}, ${key}, ${status}, now() - make_interval(days => ${daysAgo}), now() - make_interval(days => ${daysAgo}))`;
    await task('patrol', 'round', 'done', retention.KEEP_PATROL_DAYS + 1);
    await task('patrol', 'round', 'done', 1);
    await task('write', 'old', 'done', retention.KEEP_DAYS + 5);
    await task('write', 'recent', 'done', retention.KEEP_DAYS - 5);
    await task('parse', 'old', 'done', 400);
    // Kept whatever their age: that a document was planned, and failures nobody has looked at.
    await task('plan', 'doc_old', 'done', 400);
    await task('write', 'failed', 'failed', 400);

    expect(await retention.trimTasks()).toBe(3);
    const left = (await sql<{ kind: string; key: string }[]>`select kind, key from tasks order by kind, key`).map(
      (t) => `${t.kind}:${t.key}`,
    );
    expect(left).toEqual(['patrol:round', 'plan:doc_old', 'write:failed', 'write:recent']);
    const done = (kind: string, counts: Array<{ kind: string; status: string; n: number }>) =>
      counts.find((c) => c.kind === kind && c.status === 'done')?.n ?? 0;
    const counts = await retention.taskCounts();
    expect([done('patrol', counts), done('write', counts), done('parse', counts), done('plan', counts)]).toEqual([
      2, 2, 1, 1,
    ]);
    expect(counts.find((c) => c.kind === 'write' && c.status === 'failed')?.n).toBe(1);

    // The next pass starts where this one stopped and finds nothing; what ages later is found then.
    expect(await retention.trimTasks()).toBe(0);
    await sql`update tasks set finished_at = now() - make_interval(days => ${retention.KEEP_DAYS + 1}) where key = 'recent'`;
    await sql`update job_state set state = state || ${sql.json({ upTo: new Date(Date.now() - (retention.KEEP_DAYS + 2) * 86400_000).toISOString() })} where name = 'tasks.trimmed'`;
    expect(await retention.trimTasks()).toBe(1);
    expect(done('write', await retention.taskCounts())).toBe(2);
  });

  it('resolves the links a changed page can have moved, and recounts what they point at', async () => {
    await wipe();
    await page('a', '휴가');
    await page('b', '수당');
    await page('c', '복무');
    await link('b', '휴가');
    await link('c', '휴가');
    await link('c', '없는글');
    // A page does not link to itself, whatever it calls itself.
    await link('a', '휴가');

    expect(await links.relink({ articleIds: ['art_a'] })).toBe(2);
    expect([
      await target('b', '휴가'),
      await target('c', '휴가'),
      await target('c', '없는글'),
      await target('a', '휴가'),
    ]).toEqual(['top_a', 'top_a', null, null]);
    expect(await inlinks('a')).toBe(2);
    // Nothing changed: nothing is written.
    expect(await links.relink({ articleIds: ['art_a'] })).toBe(0);

    // A second page of the same name: its own title is preferred to another page's alias.
    await page('d', '연가', { names: ['휴가'] });
    expect(await links.relink({ articleIds: ['art_d'] })).toBe(1);
    expect(await target('a', '휴가')).toBe('top_d');
    expect(await target('b', '휴가')).toBe('top_a');

    // The page goes: links to its name move to the page that still carries it.
    await sql`update articles set status = 'retired' where id = 'art_a'`;
    expect(await links.relink({ articleIds: ['art_a'] })).toBe(2);
    expect([await target('b', '휴가'), await target('c', '휴가')]).toEqual(['top_d', 'top_d']);
    // The withdrawn page's own link is still a link.
    expect([await inlinks('a'), await inlinks('d')]).toEqual([0, 3]);

    // A name a page lost says nothing through the page; the name itself is handed over.
    await sql`delete from article_names where article_id = 'art_d' and norm = '휴가'`;
    expect(await links.relink({ norms: ['휴가'] })).toBe(3);
    expect(await target('b', '휴가')).toBeNull();
    expect(await inlinks('d')).toBe(0);

    // The pass over everything comes to the same, from any starting point.
    await sql`update articles set status = 'published' where id = 'art_a'`;
    await sql`update links set to_topic_id = 'top_c'`;
    await sql`update articles set inlinks = 9`;
    expect(await links.relinkWhole()).toBe(4);
    expect([
      await target('b', '휴가'),
      await target('c', '휴가'),
      await target('c', '없는글'),
      await target('a', '휴가'),
    ]).toEqual(['top_a', 'top_a', null, null]);
    expect([await inlinks('a'), await inlinks('b'), await inlinks('c'), await inlinks('d')]).toEqual([2, 0, 0, 0]);
  });

  it('brings links up to date from the pages changed since the last round, and reads all of them once a day', async () => {
    await wipe();
    await page('a', '휴가');
    await page('b', '수당');
    await link('b', '휴가');
    // The first round has nothing to go by and reads everything.
    expect(await patrol.relinkRound()).toBe(1);
    expect(await target('b', '휴가')).toBe('top_a');

    // A page published after it is found by its time; one that did not change is not read.
    await page('c', '복무');
    await link('b', '복무');
    await link('a', '없던글');
    await sql`update articles set updated_at = now() - interval '1 hour' where id in ('art_a', 'art_b')`;
    await page('d', '없던글');
    await sql`update articles set updated_at = now() - interval '1 hour' where id = 'art_d'`;
    expect(await patrol.relinkRound()).toBe(1);
    expect([await target('b', '복무'), await target('a', '없던글')]).toEqual(['top_c', null]);

    // A day later every link is read again, and what no page announced is found.
    await sql`update job_state set state = jsonb_set(state, '{wholeAt}', to_jsonb((now() - interval '25 hours')::text)) where name = 'patrol.relink'`;
    expect(await patrol.relinkRound()).toBe(1);
    expect(await target('a', '없던글')).toBe('top_d');
  });

  it('walks through the pages of an older recipe once, most read first, and remembers where it is', async () => {
    await wipe();
    await sql`insert into settings (key, value) values ('patrol.refreshPerRound', '2') on conflict (key) do update set value = excluded.value`;
    await page('a', '가', { recipe: 'old' });
    await page('b', '나', { recipe: 'old' });
    await page('c', '다', { recipe: 'old' });
    await page('d', '라'); // current
    await page('e', '마', { recipe: 'old', human: true }); // a person's lines are not written over
    await page('f', '바', { model: 'writer-before' });
    for (const [id, weight] of [
      ['a', 1],
      ['b', 5],
      ['d', 9],
      ['f', 3],
    ] as const) {
      await sql`insert into popularity (subject_type, subject_id, weight) values ('article', ${`art_${id}`}, ${weight})`;
    }
    const queued = async () =>
      (await sql<{ key: string }[]>`select key from tasks where kind = 'write' and status = 'queued' order by id`).map(
        (t) => t.key,
      );
    const finish = () => sql`update tasks set status = 'done', finished_at = now() where status = 'queued'`;

    // Most read first; the page of the current recipe is passed over.
    expect(await patrol.refresh()).toBe(2);
    expect(await queued()).toEqual(['top_b', 'top_f']);
    // Not while writing is waiting.
    expect(await patrol.refresh()).toBe(0);
    await finish();
    // On from where it stopped: the last page that is read, then those nobody reads.
    expect(await patrol.refresh()).toBe(2);
    expect(await queued()).toEqual(['top_a', 'top_c']);
    await finish();
    // The walk ends; the page a person edited was never queued.
    expect(await patrol.refresh()).toBe(0);
    const [state] = await sql<
      { state: { phase: string } }[]
    >`select state from job_state where name = 'patrol.refresh'`;
    expect(state?.state.phase).toBe('done');
    // A finished walk asks nothing of the pages until the recipe changes.
    await sql`update revisions set stats = jsonb_set(stats, '{prompt_version}', '"older"') where id = 'rev_d'`;
    expect(await patrol.refresh()).toBe(0);
    const llm = config.llm as { model: string };
    const model = llm.model;
    try {
      llm.model = 'writer-b';
      // Every page is of an older recipe now; those tried within the week are left alone.
      expect(await patrol.refresh()).toBe(1);
      expect(await queued()).toEqual(['top_d']);
    } finally {
      llm.model = model;
    }
  });

  it('keeps the names of concepts between documents and still finds one added a moment ago', async () => {
    await wipe();
    mentions.forgetConceptNames();
    const document = async (id: string, text: string) => {
      await sql`insert into documents (id, collection_id, title, title_norm, audience_id) values (${`doc_${id}`}, 'col_1', ${id}, ${id}, 'aud_all')`;
      await sql`insert into document_versions (id, collection_id, document_id, filename, format, bytes, sha256, storage_key) values (${`ver_${id}`}, 'col_1', ${`doc_${id}`}, ${`${id}.txt`}, 'txt', 1, ${id}, ${id})`;
      await sql`update documents set current_version_id = ${`ver_${id}`} where id = ${`doc_${id}`}`;
      await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id) values (${`seg_${id}`}, ${`doc_${id}`}, ${id}, 'text', '제1조', ${text}, 10, ${`ver_${id}`})`;
      await sql`insert into version_segments (version_id, ordinal, segment_id, key, label) values (${`ver_${id}`}, 1, ${`seg_${id}`}, '1', '제1조')`;
    };
    const concept = async (id: string, name: string) => {
      await sql`insert into topics (id, kind, name, name_norm) values (${`top_${id}`}, 'concept', ${name}, ${name})`;
      await sql`insert into topic_names (topic_id, name, norm, document_id) values (${`top_${id}`}, ${name}, ${name}, 'doc_home')`;
    };
    await document('home', '정의를 둔다.');
    await concept('leave', '특별휴가');
    await document('one', '특별휴가를 신청한 사람은 특별휴가 기간에 수당을 받는다. 육아시간도 같다.');
    expect(await mentions.scanDocumentForConcepts('doc_one')).toEqual(['top_leave']);
    // Already drawn on: not found a second time.
    expect(await mentions.scanDocumentForConcepts('doc_one')).toEqual([]);

    // A concept named after the names were read is found in the next document all the same.
    await concept('care', '육아시간');
    await document('two', '육아시간을 쓰는 날에도 특별휴가를 낼 수 있다. 육아시간은 하루 두 시간이다.');
    expect((await mentions.scanDocumentForConcepts('doc_two')).sort()).toEqual(['top_care']);
    // One mention of a short name is not enough (as before); and a concept that is gone takes no evidence.
    await sql`update topics set status = 'retired' where id = 'top_care'`;
    await document('three', '육아시간과 육아시간, 육아시간.');
    expect(await mentions.scanDocumentForConcepts('doc_three')).toEqual([]);
    const [dirty] = await sql<{ dirty: boolean }[]>`select dirty from topics where id = 'top_leave'`;
    expect(dirty?.dirty).toBe(true);
  });
});
