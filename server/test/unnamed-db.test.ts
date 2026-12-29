/**
 * A source that stops being shown after a page, a post, a thread and comments were written from it: what named it is put
 * in other words once, what people wrote stays, versions from before are not opened, and all of it returns when the
 * source is shown again.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../src/auth/acl.ts';
import { modelServer, type Reply } from './helpers/model-server.ts';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

const db = await createTestDatabase();
const TITLE = 'Larkfield Duty Guideline';
const numbered = (text: string) => [...text.matchAll(/^(\d+): (.*)$/gm)].map((m) => ({ n: Number(m[1]), line: m[2]! }));
/** What was asked of the model, by step. */
const steps: Array<{ step: 'find' | 'write' | 'read'; user: string }> = [];
/** Finds the name of the source in the lines it is asked of, writes a line without it, and reads what was written. */
const answer = (user: string) => {
  if (user.includes('[Lines to go through]')) {
    steps.push({ step: 'find', user });
    const of = user.split('[Lines to go through]\n')[1]!.split('\n')[0]!.split(', ').map(Number);
    const text = user.split('[Text]\n')[1]!.split('\n\n[Lines to go through]')[0]!;
    return {
      lines: numbered(text).flatMap((l) =>
        of.includes(l.n) ? [{ n: l.n, calls: l.line.includes(TITLE) ? [TITLE] : [] }] : [],
      ),
    };
  }
  if (user.includes('[Before]')) {
    steps.push({ step: 'read', user });
    const pairs = [...user.matchAll(/^(\d+)\n {2}\[Before\] (.*)\n {2}\[After\] (.*)$/gm)];
    return {
      lines: pairs.map(([, n, was, now]) => ({
        n: Number(n),
        ...(was!.includes('back gate') && !now!.includes('back gate')
          ? { wrong: 'the back gate is gone', kind: 'lost' }
          : { wrong: '', kind: '' }),
      })),
    };
  }
  steps.push({ step: 'write', user });
  return {
    lines: numbered(user.split('[Lines]\n')[1]!).map(({ n, line }) => ({
      n,
      fact: '',
      text: line.startsWith('This is set out in')
        ? ''
        : line
            .replace(/The 〈blank〉 says that the/, 'The')
            .replace('〈blank〉', 'duty')
            .replace(user.includes('What was wrong') ? '' : ' and the back gate', ''),
    })),
  };
};
const server = await modelServer({
  reply: (body): Reply => ({
    text:
      body.max_tokens === 1
        ? '{'
        : JSON.stringify(answer((body.messages as Array<{ content: string }>).at(-1)!.content)),
  }),
});
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  LLM_BASE_URL: `${server.url}/v1`,
  LLM_MODEL: 'small',
  CONTENT_LANG: 'en',
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  EMBEDDING_BASE_URL: '',
  RERANK_BASE_URL: '',
  LOG_LEVEL: 'silent',
});
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });
const asked = () => server.asked.filter((a) => a.body.max_tokens !== 1).length;

describe.skipIf(!db)('a source that is no longer shown', () => {
  let sql: typeof import('../src/db.ts').sql;
  let unnameTask: typeof import('../src/compile/unnamed.ts').unnameTask;
  let setShown: typeof import('../src/drive/security.ts').setShown;
  let views: typeof import('../src/api/views.ts');
  let reader: Viewer;
  let admin: Viewer;
  const cite = '[@seg_doc_a_0]';

  /** The queued tasks of rewording, those they queue in turn as well, except the look a while later. */
  const work = async () => {
    for (;;) {
      const [t] = await sql<{ id: string; payload: Record<string, unknown> }[]>`
        update tasks set status = 'done' where id = (select id from tasks where kind = 'unname' and status = 'queued' and run_after <= now() + interval '1 minute' limit 1)
        returning id::text, payload`;
      if (!t) return;
      await unnameTask(t.payload, { id: t.id });
    }
  };
  const page = async (id: string, kind: string, title: string, body: string, meta: Record<string, unknown> = {}) => {
    await sql`insert into topics (id, kind, name, name_norm, dirty) values (${`top_${id}`}, ${kind}, ${title}, ${title}, false)`;
    await sql`insert into articles (id, topic_id, variant_key, required_audiences, level, title, title_norm, summary, status)
              values (${`art_${id}`}, ${`top_${id}`}, 'aud_all', '{aud_all}', 0, ${title}, ${title}, ${`The ${TITLE} says that the handover is at 08:00.${cite}`}, 'published')`;
    await sql`insert into revisions (id, article_id, seq, title, summary, body, meta, evidence_segment_ids, evidence_document_ids, required_audiences, level, input_hash, change_kind, note, author, author_type, created_at)
              values (${`rev_${id}`}, ${`art_${id}`}, 1, ${title}, ${`The ${TITLE} says that the handover is at 08:00.${cite}`}, ${body}, ${sql.json(meta as never)}, '{seg_doc_a_0,seg_doc_a_1,seg_doc_b_0}', '{doc_a,doc_b}', '{aud_all}', 0, 'x', 'create', ${`${TITLE} (2026-03-01) taken in`}, 'agent:writer', 'agent', now() - interval '3 days')`;
    await sql`update articles set current_revision_id = ${`rev_${id}`} where id = ${`art_${id}`}`;
    await sql`insert into topic_evidence (topic_id, segment_id, document_id) values (${`top_${id}`}, 'seg_doc_a_0', 'doc_a')`;
  };
  const now = async (id: string) =>
    (
      await sql<{ title: string; summary: string; body: string; seq: number; change_kind: string; note: string }[]>`
        select r.title, r.summary, r.body, r.seq, r.change_kind, r.note from revisions r join articles a on a.current_revision_id = r.id where a.id = ${`art_${id}`}`
    )[0]!;

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    ({ unnameTask } = await import('../src/compile/unnamed.ts'));
    ({ setShown } = await import('../src/drive/security.ts'));
    views = await import('../src/api/views.ts');
    const { lineKey } = await import('../src/compile/human.ts');
    const { loadViewer } = await import('../src/auth/acl.ts');
    const { createUser } = await import('../src/auth/session.ts');
    const col = (await (await import('../src/seed.ts')).seed()).collectionId;
    admin = (await loadViewer(
      await createUser({ login: 'boss', name: 'Boss', password: 'boss-password-1', isAdmin: true }),
    ))!;
    reader = (await loadViewer(await createUser({ login: 'reader', name: 'Reader', password: 'reader-password-1' })))!;
    for (const [id, title, texts] of [
      ['doc_a', TITLE, ['The handover is at 08:00.', '| Post | People |\n| --- | --- |\n| Gate | 2 |']],
      ['doc_b', 'Larkfield canteen', ['Lunch is at 12:00.']],
    ] as const) {
      await sql`insert into documents (id, collection_id, title, title_norm, audience_id, level, current_version_id, issuer) values (${id}, ${col}, ${title}, ${title}, 'aud_all', 0, ${`ver_${id}`}, 'Front office')`;
      await sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq, title, linked_at)
                values (${`ver_${id}`}, ${id}, ${col}, ${`${title}.txt`}, 'txt', 1, ${id}, ${id}, 'linked', 1, ${title}, now())`;
      for (const [i, text] of texts.entries()) {
        await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id) values (${`seg_${id}_${i}`}, ${id}, ${`${id}${i}`}, 'para', ${`p. ${i + 1}`}, ${text}, 9, ${`ver_${id}`})`;
        await sql`insert into version_segments (version_id, ordinal, segment_id, key, label, change) values (${`ver_${id}`}, ${i}, ${`seg_${id}_${i}`}, ${`p${i}`}, ${`p. ${i + 1}`}, 'added')`;
      }
    }
    const said = `The ${TITLE} says that the handover is at 08:00.${cite}`;
    const lunch = 'Lunch is at 12:00.[@seg_doc_b_0]';
    await page('plain', 'concept', 'Handover', `## Times\n\n${said}\n\n${lunch}`);
    await page('table', 'concept', 'Posts', `## Times\n\n${said}\n\n{{원문:seg_doc_a_1}}\n\n${lunch}`);
    const mine = `I read the ${TITLE} twice.`;
    await page('edited', 'concept', 'Notes', `${said}\n\n${mine}`, {
      human: { lines: [{ h: lineKey(mine), by: 'reader' }] },
    });
    await page('post', 'post', `What the ${TITLE} asks`, `${said}\n\n${lunch}`);
    const { id: agent } = await (await import('../src/agents/store.ts')).defaultAgent();
    await sql`insert into community_boards (id, slug, name) values ('brd_a', 'desk', 'The desk')`;
    await sql`insert into community_threads (id, board_id, title, body, flair, author_id, origin, required_audiences, evidence_segment_ids, evidence_document_ids, created_at)
              values ('thr_a', 'brd_a', 'When is the handover?', ${said}, 'question', ${agent}, '{}', '{aud_all}', '{seg_doc_a_0}', '{doc_a}', now() - interval '2 days')`;
    for (const [id, type, by, body] of [
      ['cmt_agent', 'agent', agent, said],
      ['cmt_empty', 'agent', agent, `This is set out in the ${TITLE}.${cite}`],
      ['cmt_person', 'user', reader.userId, said],
    ] as const)
      await sql`insert into comments (id, target_type, target_id, author_type, author_id, body, role, required_audiences, evidence_segment_ids, evidence_document_ids, created_at)
                values (${id}, 'thread', 'thr_a', ${type}, ${by}, ${body}, 'comment', '{aud_all}', '{seg_doc_a_0}', '{doc_a}', now() - interval '2 days')`;
  });
  afterAll(async () => {
    await sql?.end();
    await db?.drop();
    await server.close();
  });

  it('is taken out of what was written from it', async () => {
    expect(await setShown(admin, ['doc_a'], false)).toMatchObject({ changed: 1 });
    await work();
    for (const id of ['plain', 'table', 'edited', 'post']) {
      const p = await now(id);
      expect(p, id).toMatchObject({ seq: 2, change_kind: 'repair' });
      expect(`${p.summary}\n${p.body}`).toContain(`The handover is at 08:00.${cite}`);
      expect(`${p.title}\n${p.note}\n${p.summary}`).not.toContain(TITLE);
      expect(p.body.includes(TITLE), id).toBe(id === 'edited');
    }
    expect((await now('post')).title).toBe('What the duty asks');
    const [t] = await sql`select title, body from community_threads where id = 'thr_a'`;
    expect(t!.body).toBe(`The handover is at 08:00.${cite}`);
    const said = await sql<{ id: string; body: string; gone: boolean }[]>`
      select id, body, removed_at is not null as gone from comments order by id`;
    // One that said only where a thing is written has nothing left to say.
    expect(said.map((c) => [c.id, c.body.includes(TITLE), c.gone])).toEqual([
      ['cmt_agent', false, false],
      ['cmt_empty', false, true],
      ['cmt_person', true, false],
    ]);
  });

  it('is not named in what is written from it afterwards', async () => {
    const { unspoken } = await import('../src/compile/unspoken.ts');
    const text = `The ${TITLE} says that the gate is closed at 22:00. Lunch is at 12:00.[@seg_doc_b_0]`;
    const on = { documents: ['doc_a', 'doc_b'] };
    // By the sentence: what rests on the other source is as it was.
    expect((await unspoken([text], on, '0')).texts).toEqual([
      'The gate is closed at 22:00. Lunch is at 12:00.[@seg_doc_b_0]',
    ]);
    const count = asked();
    expect((await unspoken([text], { documents: ['doc_b'] }, '0')).texts).toEqual([text]);
    expect(asked()).toBe(count);
  });

  it('is written about again where the first try lost something', async () => {
    const { unspoken } = await import('../src/compile/unspoken.ts');
    const text = `The ${TITLE} says that the front gate and the back gate close at 22:00.${cite}`;
    steps.length = 0;
    const said = await unspoken([text], { documents: ['doc_a'] }, '0');
    expect(said.texts).toEqual([`The front gate and the back gate close at 22:00.${cite}`]);
    expect(steps.map((s) => s.step)).toEqual(['find', 'find', 'write', 'read', 'write', 'read']);
    // The name is not in front of whoever writes the line, and what was wrong is.
    const again = steps.filter((s) => s.step === 'write')[1]!.user;
    expect(again).not.toContain(TITLE);
    expect(again).toContain('the back gate is gone');
  });

  it('has a page that showed a passage of it whole written again, and no other', async () => {
    const waiting = await sql<{ id: string }[]>`select id from topics where dirty order by id`;
    expect(waiting.map((t) => t.id)).toEqual(['top_table']);
    const queued = await sql<{ key: string }[]>`select key from tasks where kind = 'write' and status = 'queued'`;
    expect(queued.map((t) => t.key)).toEqual(['top_table']);
  });

  it('is looked for once more later, and nothing is put in other words twice', async () => {
    const before = asked();
    const [later] = await sql<{ payload: Record<string, unknown> }[]>`
      select payload from tasks where kind = 'unname' and status = 'queued' and run_after > now() + interval '10 minutes'`;
    expect(later!.payload).toMatchObject({ later: true, documents: ['doc_a'] });
    expect(await unnameTask(later!.payload, { id: '0' })).toEqual({ texts: 0 });
    expect(asked()).toBe(before);
  });

  it('has the versions from before left out of the history', async () => {
    for (const who of [reader, admin]) {
      const h = (await views.articleHistory(who, 'art_plain'))!;
      expect(h.revisions.map((r) => r.seq)).toEqual([2]);
      expect(await views.loadArticle(who, 'art_plain', 1)).toBeUndefined();
      expect(await views.loadArticle(who, 'art_plain', 2)).toBeDefined();
    }
  });

  it('has everything back when it is shown again', async () => {
    await setShown(admin, ['doc_a'], true);
    const h = (await views.articleHistory(reader, 'art_plain'))!;
    expect(h.revisions.map((r) => r.seq)).toEqual([2, 1]);
    expect((await views.loadArticle(reader, 'art_plain', 1))!.body).toContain(TITLE);
    const [d] = await sql`select audience_id, kept_since from documents where id = 'doc_a'`;
    expect(d).toEqual({ audience_id: 'aud_all', kept_since: null });
  });
});
