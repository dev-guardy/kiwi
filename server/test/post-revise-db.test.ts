/**
 * A post brought up to date because a source it cites changed, against a database of its own, with the models replaced
 * by stubs. What changed under it is told by code: a new edition that touches nothing it cites asks no model and
 * leaves no trace. A sentence that no longer holds is said again and the rest stands word for word; one that says the
 * same in other words keeps its own; and the post never speaks of its upkeep. Every page and rule here is made up.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

/** What the stubs answer, and what they were asked. */
const model = vi.hoisted(() => ({
  asked: [] as string[],
  /** The blogger's sentence for one that fell, by its number. */
  says: (_n: number, _was: string): string => '',
  /** What a pair comes to. */
  is: 'another',
  meanwhile: null as null | (() => Promise<unknown>),
}));
vi.mock('../src/llm/client.ts', async (original) => {
  const real = await original<typeof import('../src/llm/client.ts')>();
  return {
    ...real,
    // The verifier: a sentence holds where the passage it cites has its words for the length of a loan.
    chat: vi.fn(async (o: { purpose: string; user: string }) => {
      model.asked.push(o.purpose);
      await model.meanwhile?.();
      const lines = [...o.user.matchAll(/^L(\d+): (.*)$/gm)].map(([, n, text]) => {
        const s = Number(/\[S(\d+)\]/.exec(text!)?.[1] ?? 1);
        const quote = /twenty-one days|walks the quay every two hours/.exec(text!)?.[0];
        return quote
          ? { line: Number(n), verdict: 'ok', kind: 'fact', quotes: [{ s, quote }] }
          : { line: Number(n), verdict: 'drop', kind: 'fact', problem: 'contradicts' };
      });
      return { text: JSON.stringify({ lines }), truncated: false, completionTokens: 1, cost: 0 };
    }),
    chatJson: vi.fn(async (o: { purpose: string; user: string }, schema: { parse: (x: unknown) => unknown }) => {
      model.asked.push(o.purpose);
      if (o.purpose !== 'blog.revise') throw new Error(`unexpected call ${o.purpose}`);
      if (/^(?:전|Before): /m.test(o.user))
        return schema.parse({ pairs: [{ n: 1, is: model.is }], now: 'Loans run for twenty-one days, not fourteen.' });
      const only = /\[(?:고칠 줄|Lines to correct)\]\n([\d, ]+)/.exec(o.user)?.[1]?.split(', ') ?? [];
      return schema.parse({
        lines: only.map((n) => ({
          n: Number(n),
          text: model.says(Number(n), new RegExp(`^${n}\\. (.*)$`, 'm').exec(o.user)?.[1] ?? ''),
        })),
      });
    }),
  };
});

const db = await createTestDatabase();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-post-revise-'));
for (const name of Object.keys(process.env))
  if (/^(LLM_|EMBEDDING_|RERANK_|VISION_|WATCH_DIR$|WEB_)/.test(name)) delete process.env[name];
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  DATA_DIR: dataDir,
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  LLM_BASE_URL: 'http://127.0.0.1:1',
  LLM_MODEL: 'stand-in',
  LOG_LEVEL: 'error',
});

const HOURS = 'The harbour watch walks the quay every two hours.';
const OPENS = 'The reading room opens at nine.';
const CARDS = 'Every borrower carries a card.';

describe.skipIf(!db)('a post weighed again', () => {
  let sql: typeof import('../src/db.ts').sql;
  let postTask: typeof import('../src/social/blog.ts').postTask;
  let audience = '';
  const due = (topic: string) =>
    sql<{ dirty: boolean; reasons: Array<{ type: string }> }[]>`
      select dirty, dirty_reasons as reasons from topics where id = ${topic}`.then((r) => r[0]!);
  const revisions = (topic: string) =>
    sql<{ seq: number; body: string; summary: string; note: string; change_kind: string }[]>`
      select r.seq, r.body, r.summary, r.note, r.change_kind from revisions r join articles a on a.id = r.article_id
      where a.topic_id = ${topic} order by r.seq`;
  /** A post as its blogger left it, due for the reason given. */
  const post = async (topic: string, body: string, summary = '', reasons = [{ type: 'source_revision' }]) => {
    await sql`insert into topics (id, kind, name, name_norm, dirty, dirty_reasons)
              values (${topic}, 'post', ${topic}, ${topic}, true, ${sql.json(reasons as never)})`;
    await sql`insert into articles (id, topic_id, variant_key, required_audiences, level, title, title_norm)
              values (${`art_${topic}`}, ${topic}, ${audience}, ${[audience]}, 0, ${topic}, ${topic})`;
    await sql`insert into revisions (id, article_id, seq, title, summary, body, meta, required_audiences, level, input_hash, change_kind, author)
              values (${`rev_${topic}`}, ${`art_${topic}`}, 1, ${topic}, ${summary}, ${body}, '{}'::jsonb, ${[audience]}, 0, 'x', 'create', 'agent:writer')`;
    await sql`update articles set current_revision_id = ${`rev_${topic}`} where id = ${`art_${topic}`}`;
  };
  const weigh = (topic: string) => postTask({ topicId: topic, revise: 'sources' }, { id: 't1' });

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    await (await import('../src/seed.ts')).seed();
    await (await import('../src/agents/store.ts')).ensureAgents();
    postTask = (await import('../src/social/blog.ts')).postTask;
    audience = (await import('../src/auth/acl.ts')).ALL_AUDIENCE_ID;
    // Two editions of one set of rules: the length of a loan changed, the watch and the opening hours did not, and the
    // second edition was cut anew so that the line on cards stands with the hours.
    const [c] = await sql<{ id: string }[]>`select id from collections limit 1`;
    await sql`insert into documents (id, collection_id, title, title_norm, audience_id, level)
              values ('doc_rules', ${c!.id}, 'House rules', 'houserules', ${audience}, 0)`;
    for (const n of [1, 2])
      await sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq)
                values (${`ver_${n}`}, 'doc_rules', ${c!.id}, 'rules.txt', 'txt', 1, ${`sha${n}`}, ${`k${n}`}, 'linked', ${n})`;
    await sql`update documents set current_version_id = 'ver_2' where id = 'doc_rules'`;
    const passage = async (id: string, text: string) =>
      sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id)
          values (${id}, 'doc_rules', ${id}, 'para', '', ${text}, 9, 'ver_1')`;
    await passage('seg_loan14', 'A loan runs for fourteen days.');
    await passage('seg_loan21', 'A loan runs for twenty-one days.');
    await passage('seg_watch', HOURS);
    await passage('seg_opens', OPENS);
    await passage('seg_opens2', OPENS.replace('at nine', 'at  nine'));
    const stands = async (v: string, ids: Array<[string, string | null]>) => {
      for (const [i, [id, prev]] of ids.entries())
        await sql`insert into version_segments (version_id, ordinal, segment_id, key, label, prev_segment_id, change)
                  values (${v}, ${i}, ${id}, ${id}, '', ${prev}, ${prev ? 'changed' : 'same'})`;
    };
    await stands('ver_1', [
      ['seg_loan14', null],
      ['seg_watch', null],
      ['seg_opens', null],
    ]);
    await stands('ver_2', [
      ['seg_loan21', 'seg_loan14'],
      ['seg_watch', null],
      ['seg_opens2', 'seg_opens'],
    ]);
  });
  beforeEach(() => {
    Object.assign(model, { asked: [], is: 'another', meanwhile: null, says: () => '' });
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('asks no model and leaves no trace where nothing it cites changed', async () => {
    await post('top_watch', `${HOURS}[@seg_watch] ${OPENS}[@seg_opens]`);
    expect(await weigh('top_watch')).toMatchObject({ revised: false, why: 'nothing it cites changed' });
    expect(model.asked).toEqual([]);
    expect(await due('top_watch')).toMatchObject({ dirty: false, reasons: [] });
    expect(await revisions('top_watch')).toHaveLength(1);
  });

  it('says again what no longer holds, and nothing of having done so', async () => {
    const rest = `${HOURS}[@seg_watch] ${CARDS}[@seg_opens]`;
    await post(
      'top_loan',
      `How long may you keep a book? Fewer than you think.\n\n## Fourteen days\n\nYou have fourteen days (14 days) to bring it back.[@seg_loan14]\n\n${rest}`,
      'Why 14 days is enough.',
    );
    model.says = (_n, was) =>
      was.replace('fourteen days (14 days)', 'twenty-one days (21 days)').replace('14 days', '21 days');
    expect(await weigh('top_loan')).toMatchObject({ revised: true, sentences: 1 });
    const [, now] = await revisions('top_loan');
    expect(now).toMatchObject({
      change_kind: 'source_revision',
      note: 'Loans run for twenty-one days, not fourteen.',
      summary: 'Why 21 days is enough.',
    });
    expect(now!.body).toContain('You have twenty-one days (21 days) to bring it back.[@seg_loan21]');
    expect(now!.body).toContain(HOURS);
    expect(now!.body).not.toMatch(/^>|updated|업데이트/im);
    // Weighed once, it is not weighed again for the same change.
    await sql`update topics set dirty = true, dirty_reasons = '[{"type": "source_revision"}]' where id = 'top_loan'`;
    model.asked = [];
    expect(await weigh('top_loan')).toMatchObject({ why: 'nothing it cites changed' });
    expect(model.asked).toEqual([]);
  });

  it('keeps its own words where the new ones say the same, under the passage that says it now', async () => {
    const body = `Bring it back within the time on the slip.[@seg_loan14] ${HOURS}[@seg_watch] ${OPENS}[@seg_opens]`;
    await post('top_slip', body);
    model.is = 'same';
    model.says = () => 'Bring the book back by the time on the slip, twenty-one days.[S1]';
    expect(await weigh('top_slip')).toMatchObject({ revised: false, why: 'it still holds' });
    const [, now] = await revisions('top_slip');
    expect(now).toMatchObject({ change_kind: 'links', note: '' });
    expect(now!.body).toBe(body.replace('seg_loan14', 'seg_loan21').replace('seg_opens', 'seg_opens2'));
  });

  it('keeps a reason that came while the blogger weighed it', async () => {
    await post('top_lights', `A loan runs for twenty-one days.[@seg_loan14] ${HOURS}[@seg_watch] ${OPENS}[@seg_opens]`);
    model.meanwhile = () =>
      sql`update topics set dirty_reasons = '[{"type": "source_revision"}, {"type": "source_removed"}]' where id = 'top_lights'`;
    await weigh('top_lights');
    const after = await due('top_lights');
    expect(after.dirty).toBe(true);
    expect(after.reasons.map((r) => r.type)).toEqual(['source_revision', 'source_removed']);
  });

  it('takes what earlier versions said of a post’s upkeep out of it, and the revisions that were nothing else', async () => {
    const said = '## Fines\n\nA late book costs ten cents a day.[@seg_opens]';
    const told = [
      said,
      `> Updated (18 Dec 2026): The rules changed, the post agrees with them.\n\n${said}`,
      `> 업데이트(2026.12.20): 업데이트 날짜를 고쳤어요\n> Updated (18 Dec 2026): The rules changed, the post agrees with them.\n\n${said}`,
      `> Updated (21 Dec 2026): The fine is twenty cents.\n\n${said.replace('ten', 'twenty')}\n\n> Kept as quoted.`,
    ];
    await post('top_told', told[0]!);
    for (const [i, body] of told.entries())
      if (i)
        await sql`insert into revisions (id, article_id, seq, title, body, meta, required_audiences, level, input_hash, change_kind, author)
                  values (${`rev_told_${i}`}, 'art_top_told', ${i + 1}, 'top_told', ${body}, '{}'::jsonb, ${[audience]}, 0, 'x', 'source_revision', 'agent:writer')`;
    await sql`update articles set current_revision_id = 'rev_told_2' where id = 'art_top_told'`;
    const text = await readFile(new URL('../migrations/068_posts_without_upkeep.sql', import.meta.url), 'utf8');
    await sql.begin((tx) => tx.unsafe(text));
    expect((await revisions('top_told')).map((r) => [r.seq, r.body])).toEqual([
      [1, said],
      [4, `${said.replace('ten', 'twenty')}\n\n> Kept as quoted.`],
    ]);
    const [a] = await sql`select current_revision_id as id from articles where id = 'art_top_told'`;
    expect(a!.id).toBe('rev_top_told');
  });
});
