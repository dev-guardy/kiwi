/**
 * Weeding what arrives (drive/weed.ts), against a database of its own, with the model replaced by a stub: a copy of a
 * source here before it, read by readers who may all read that one, goes to the trash before it is filed, with its
 * reason; one whose readers would lose it stays, and so do a new edition and what gathers several sources. A small
 * source the model is sure holds nothing to look up goes; one it keeps stays, and one with an issuer is not even
 * asked about. What a person took back out of the trash is not weighed again, and an administrator can turn weeding
 * off. A source marked with security groups is left to a person. Every source here is made up.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

/** What the stub model was asked to weigh, by title. It keeps everything but what is titled as a test. */
const model = vi.hoisted(() => ({ weighed: [] as string[], filed: [] as string[] }));
vi.mock('../src/llm/client.ts', async (original) => {
  const real = await original<typeof import('../src/llm/client.ts')>();
  const numbered = (user: string) =>
    [...user.matchAll(/^N(\d+) "([^"]*)"/gm)].map((m) => ({ n: Number(m[1]), title: m[2]! }));
  return {
    ...real,
    // Profiles are not what is tested: refused at once, as a model that is down is refused after its retries.
    chat: vi.fn(async () => {
      throw new Error('no model answers here');
    }),
    chatJson: vi.fn(async (o: { purpose: string; user: string }, schema: { parse: (x: unknown) => unknown }) => {
      const sources = numbered(o.user);
      if (o.purpose === 'drive.weed') {
        model.weighed.push(...sources.map((s) => s.title));
        return schema.parse({
          sources: sources.map((s) => ({
            source: s.n,
            keep: !/^Upload test/.test(s.title),
            confidence: 0.95,
            reason: /^Upload test/.test(s.title) ? 'Only a sentence testing the upload.' : 'A roster with names.',
          })),
        });
      }
      if (o.purpose === 'drive.file') {
        model.filed.push(...sources.map((s) => s.title));
        return schema.parse({
          files: sources.map((s) => ({ file: s.n, folder: null, new: null, confidence: 0.9, reason: 'Fits here.' })),
          strained: false,
          why: '',
        });
      }
      if (o.purpose === 'drive.arrange') return schema.parse({ keep: true, folders: [], files: [], reason: '' });
      throw new Error(`unexpected call ${o.purpose}`);
    }),
  };
});

const db = await createTestDatabase();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-weed-'));
for (const name of Object.keys(process.env))
  if (/^(LLM_|EMBEDDING_|RERANK_|VISION_|WATCH_DIR$|WEB_)/.test(name)) delete process.env[name];
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  DATA_DIR: dataDir,
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  LLM_BASE_URL: 'http://127.0.0.1:1',
  LLM_MODEL: 'stand-in',
  VISION_MODEL: '',
  VISION_BASE_URL: '',
  EMBEDDING_BASE_URL: '',
  RERANK_BASE_URL: '',
  LOG_LEVEL: 'error',
});

const RULES = [
  'Harbour Watch Rules',
  '',
  'Article 1 (Purpose) These rules set how the harbour watch is kept by night and by day.',
  'Article 2 (Rounds) The watch officer walks the quay every two hours and logs each round.',
  'Article 3 (Reports) A vessel arriving without notice is reported to the harbour master at once.',
  'Article 4 (Keeping) The round log is kept for three years.',
].join('\n');

describe.skipIf(!db)('weeding what arrives', () => {
  let sql: typeof import('../src/db.ts').sql;
  let librarian: typeof import('../src/drive/librarian.ts');
  let settings: typeof import('../src/settings.ts');
  let shared = '';
  let second = '';
  let closed = '';

  /** A file handed in loose, read and linked as the worker would: the source it became. */
  const hand = async (collectionId: string, filename: string, text: string) => {
    const { registerUpload } = await import('../src/ingest/upload.ts');
    const r = await registerUpload({ collectionId, filename, data: new TextEncoder().encode(text) });
    await (await import('../src/ingest/parse-task.ts')).parseTask({ versionId: r.versionId }, { id: '1' });
    return (
      (await (await import('../src/ingest/link-task.ts')).linkTask({ versionId: r.versionId })) as {
        documentId: string;
      }
    ).documentId;
  };
  const round = (collectionId: string) => librarian.fileTask({ collectionId }, { id: '9', key: collectionId });
  const trashed = (title: string) =>
    sql<{ trashed_by: string | null; actor_type: string; reason: string }[]>`
      select t.trashed_by, e.actor_type, e.reason from trashed_sources t
      join drive_events e on e.kind = 'trashed' and (e.before->>'trash_id') = t.id
      where t.title = ${title}`;
  const exists = async (id: string) => (await sql`select 1 from documents where id = ${id}`).length === 1;

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    shared = (await (await import('../src/seed.ts')).seed()).collectionId;
    librarian = await import('../src/drive/librarian.ts');
    settings = await import('../src/settings.ts');
    const acl = await import('../src/auth/acl.ts');
    await sql`insert into users (id, login, name, password_hash) values ('usr_reader', 'reader', 'Reader', 'x')`;
    await sql`insert into groups (id, key, name) values ('grp_port', 'port', 'Port office')`;
    await sql`insert into group_members (group_id, user_id) values ('grp_port', 'usr_reader')`;
    second = 'col_second';
    await sql`insert into collections (id, name, audience_id, level) values (${second}, 'Second', 'aud_all', 0)`;
    closed = 'col_port';
    const port = await acl.ensureAudience(['group:grp_port'], 'Port office');
    await sql`insert into collections (id, name, audience_id, level) values (${closed}, 'Port office', ${port}, 0)`;
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('puts in the trash a source another here before it says word for word, read by all its readers', async () => {
    const first = await hand(shared, 'harbour-watch.txt', RULES);
    await round(shared);
    // The same rules handed in to another collection everyone reads: nothing new for anyone.
    const copy = await hand(second, 'harbour watch (copy).txt', `${RULES}\n`);
    expect(copy).not.toBe(first);
    const r = (await round(second)) as { trashed: number; filed: number };
    expect(r).toMatchObject({ trashed: 1, filed: 0 });
    expect(await exists(copy)).toBe(false);
    expect(await exists(first)).toBe(true);
    const [t] = await trashed('Harbour Watch Rules');
    expect(t).toMatchObject({ trashed_by: null, actor_type: 'agent' });
    expect(t!.reason).toMatch(/Harbour Watch Rules/);
  });

  it('keeps a copy whose readers could not read the source that says it', async () => {
    // Only the port office reads the first; the copy everyone reads. Read by the port office, the first stays theirs.
    const own = await hand(closed, 'port-watch.txt', RULES.replace('Harbour Watch Rules', 'Port Watch Rules'));
    await round(closed);
    const open = await hand(second, 'port-watch.txt', RULES.replace('Harbour Watch Rules', 'Port Watch Rules'));
    const r = (await round(second)) as { trashed: number; filed: number };
    expect(r).toMatchObject({ trashed: 0, filed: 1 });
    expect(await exists(open)).toBe(true);
    expect(await exists(own)).toBe(true);
  });

  it('keeps a new edition, however much of it the old one says', async () => {
    const amended = RULES.replace('kept for three years', 'kept for five years');
    const id = await hand(second, 'harbour-watch-2.txt', `${amended}\nAmended 2026-09-01.`);
    await round(second);
    expect(await exists(id)).toBe(true);
  });

  it('puts in the trash a small source the model is sure holds nothing, and keeps the rest', async () => {
    model.weighed = [];
    const test = await hand(shared, 'upload-test.txt', 'Upload test\n\nThis sentence only tests the upload.');
    const roster = await hand(shared, 'roster.txt', 'Night roster\n\nKim on Monday, Lee on Tuesday.');
    const r = (await round(shared)) as { trashed: number; filed: number };
    expect(model.weighed.sort()).toEqual(['Night roster', 'Upload test']);
    expect(r).toMatchObject({ trashed: 1, filed: 1 });
    expect(await exists(test)).toBe(false);
    expect(await exists(roster)).toBe(true);
    const [t] = await trashed('Upload test');
    expect(t!.reason).toMatch(/Only a sentence testing the upload\./);
  });

  it('does not weigh again what a person took back out of the trash', async () => {
    const [t] = await sql<{ id: string }[]>`select id from trashed_sources where title = 'Upload test'`;
    const { restoreSource } = await import('../src/drive/trash.ts');
    await restoreSource(t!.id, 'usr_reader');
    const [v] = await sql<{ id: string; intake: Record<string, unknown> }[]>`
      select id, intake from document_versions where document_id is null and filename = 'upload-test.txt'`;
    expect(v!.intake).toMatchObject({ restored_from: t!.id });
    await (await import('../src/ingest/parse-task.ts')).parseTask({ versionId: v!.id }, { id: '1' });
    const back = (
      (await (await import('../src/ingest/link-task.ts')).linkTask({ versionId: v!.id })) as { documentId: string }
    ).documentId;
    model.weighed = [];
    const r = (await round(shared)) as { trashed: number; filed: number };
    expect(r).toMatchObject({ trashed: 0, filed: 1 });
    expect(model.weighed).toEqual([]);
    expect(await exists(back)).toBe(true);
  });

  it('keeps what gathers passages of several sources: put together, it may be worth having', async () => {
    const third = 'col_third';
    await sql`insert into collections (id, name, audience_id, level) values (${third}, 'Third', 'aud_all', 0)`;
    const lights = [
      'Harbour Light Rules',
      '',
      'Article 1 (Purpose) These rules set how the harbour lights are lit, checked and repaired.',
      'Article 2 (Lighting) The keeper lights the entrance beacons half an hour before sunset.',
    ].join('\n');
    await hand(shared, 'harbour-lights.txt', lights);
    await round(shared);
    const [watch1, watch2] = RULES.split('\n').slice(2, 4);
    const [light1, light2] = lights.split('\n').slice(2, 4);
    const gathered = await hand(third, 'notes.txt', ['Notes', '', watch1, watch2, light1, light2].join('\n'));
    model.weighed = [];
    expect(await round(third)).toMatchObject({ trashed: 0, filed: 1 });
    expect(await exists(gathered)).toBe(true);
  });

  it('keeps a small source that carries an issuer, without asking whether anything in it is worth keeping', async () => {
    const issued = await hand(shared, 'upload-test-3.txt', 'Upload test three\n\nA line from the harbour office.');
    await sql`update documents set issuer = 'Harbour office' where id = ${issued}`;
    model.weighed = [];
    expect(await round(shared)).toMatchObject({ trashed: 0, filed: 1 });
    expect(model.weighed).toEqual([]);
    expect(await exists(issued)).toBe(true);
  });

  it('leaves a source marked with security groups to a person: not shown to the model, weighed or filed', async () => {
    // A folder's name is shown to whoever reads a source in it, and the model would name folders from this one.
    const marked = await hand(shared, 'upload-test-5.txt', 'Upload test five\n\nA line only the port office reads.');
    const [col] = await sql<{ audience_id: string }[]>`select audience_id from collections where id = ${closed}`;
    await sql`update documents set security = ${['grp_port']}, audience_id = ${col!.audience_id} where id = ${marked}`;
    model.weighed = [];
    model.filed = [];
    expect(await round(shared)).toMatchObject({ trashed: 0, filed: 0 });
    expect(model.weighed).toEqual([]);
    expect(model.filed).toEqual([]);
    const [d] = await sql<{ filed_by: string }[]>`select filed_by from documents where id = ${marked}`;
    expect(d!.filed_by).toBe('none');
  });

  describe("the agents' own writing, handed back", () => {
    const clause =
      'The ferry stops running when the wind at the pier head is over fourteen metres a second for ten minutes.';
    const page = [
      'Two things settle whether the evening ferry sails, and the harbour master looks at them in this order.',
      'First comes the wind: a gust does not count, but ten steady minutes at the pier head do.',
      'Then the swell, which nobody measures and the skipper judges from the slip before the ramp goes down.',
      'A sailing called off is posted at the ticket office, and its tickets are good for the next day.',
    ];
    const put = async (id: string, audiences: string[], by: 'agent' | 'user' = 'agent') => {
      const { randomId } = await import('../src/util/ids.ts');
      const [source] = await sql<{ id: string }[]>`select id from segments where text like '%The ferry stops%' limit 1`;
      const body = `${page.slice(0, 2).join(' [@seg_x1y2]\n')}\n\n> ${clause} [@${source!.id}]\n\n${page.slice(2).join('\n')}`;
      const [topic, article] = [randomId('top'), randomId('art')];
      await sql`insert into topics (id, kind, name, name_norm) values (${topic}, 'synthesis', ${id}, ${id})`;
      await sql`insert into articles (id, topic_id, variant_key, title, title_norm, status, required_audiences)
        values (${article}, ${topic}, 'all', ${id}, ${id}, 'published', ${audiences})`;
      await sql`insert into revisions (id, article_id, seq, title, body, evidence_segment_ids, required_audiences, input_hash, change_kind, author, author_type)
        values (${randomId('rev')}, ${article}, 1, ${id}, ${body}, ${[source!.id]}, ${audiences}, 'x', 'create', 'x', ${by})`;
    };
    const saved = (lines: string[]) => lines.map((l) => `${l} [1]`).join('\n');

    beforeAll(async () => {
      await hand(shared, 'ferry.txt', `Ferry Rules\n\n${clause}\nThe ramp is raised by two hands and never by one.`);
      await round(shared);
      await put('When the evening ferry sails', ['aud_all']);
    });

    it('goes to the trash as what it is', async () => {
      const id = await hand(second, 'printed.txt', saved(['When the evening ferry sails', ...page, clause]));
      expect(await round(second)).toMatchObject({ trashed: 1 });
      expect(await exists(id)).toBe(false);
      const why =
        await sql`select 1 from drive_events where kind = 'trashed' and reason like '%When the evening ferry sails%'`;
      expect(why).toHaveLength(1);
    });

    it('stays where somebody goes on from it, and so does a source the page quotes', async () => {
      const memo = await hand(
        second,
        'memo.txt',
        saved([
          'Memo on the evening ferry',
          page[0]!,
          page[1]!,
          'On the ninth we waited forty minutes at the slip with sixty people and no word from anybody.',
          'I would rather we rang the school before three, because the late bus is ordered by then.',
        ]),
      );
      const quoted = await hand(
        second,
        'ferry-2.txt',
        `Ferry Rules of the East Pier\n\n${clause}\nDogs travel on deck.`,
      );
      await round(second);
      expect(await exists(memo)).toBe(true);
      expect(await exists(quoted)).toBe(true);
    });

    it('stays where some of its readers may not read the page, or a person wrote it', async () => {
      const [col] = await sql<{ audience_id: string }[]>`select audience_id from collections where id = ${closed}`;
      await sql`delete from revisions where title = 'When the evening ferry sails'`;
      await put('Ferry notes of the port office', [col!.audience_id]);
      const open = await hand(second, 'printed-2.txt', saved(['Evening ferry, printed', ...page]));
      await round(second);
      expect(await exists(open)).toBe(true);
      await sql`delete from revisions where title = 'Ferry notes of the port office'`;
      await put('Ferry notes by hand', ['aud_all'], 'user');
      const third = await hand(
        second,
        'printed-3.txt',
        saved(['Evening ferry, printed again', ...page.slice().reverse()]),
      );
      await round(second);
      expect(await exists(third)).toBe(true);
    });
  });

  it('leaves everything when an administrator turns weeding off', async () => {
    await settings.setSetting('drive.weeding', 'keep', null);
    const test = await hand(shared, 'upload-test-2.txt', 'Upload test two\n\nAnother sentence testing the upload.');
    const r = (await round(shared)) as { trashed: number; filed: number };
    expect(r).toMatchObject({ trashed: 0, filed: 1 });
    expect(await exists(test)).toBe(true);
    await settings.setSetting('drive.weeding', 'trash', null);
  });
});
