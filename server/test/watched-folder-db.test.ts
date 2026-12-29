/**
 * The watched folder against a database of its own: files saved there one after another, as people and programs leave
 * them. A note takes in the pictures it shows, also the one that is copied after it, and is read again when a picture of
 * it is drawn anew; the parts of a paper make one source; and a picture nobody shows is a source of its own.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const db = await createTestDatabase();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-watched-'));
for (const name of Object.keys(process.env))
  if (/^(LLM_|EMBEDDING_|RERANK_|VISION_|WATCH_DIR$|WEB_)/.test(name)) delete process.env[name];
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  DATA_DIR: dataDir,
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  LOG_LEVEL: 'error',
});

/** A picture as far as its first bytes tell, and another for each `n`. */
const picture = (n: number) =>
  Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.from(`lamp ${n}`)]);

describe.skipIf(!db)('the watched folder', () => {
  let sql: typeof import('../src/db.ts').sql;
  let watch: typeof import('../src/ingest/watch.ts');
  let getFile: typeof import('../src/storage.ts').getFile;
  let col = '';
  let folder = '';
  let inbox: import('../src/ingest/watch.ts').Inbox;

  const save = async (path: string, data: string | Buffer) => {
    await mkdir(dirname(join(folder, path)), { recursive: true });
    await writeFile(join(folder, path), data);
  };
  /** Two looks: a file is taken in when it lies still between them. */
  const looked = async () => [...(await inbox.scan()), ...(await inbox.scan())].sort();
  const latest = async (name: string) => {
    const [v] = await sql<{ storage_key: string }[]>`
      select storage_key from document_versions where filename = ${name} order by created_at desc limit 1`;
    return Buffer.from(await getFile(v!.storage_key)).toString();
  };

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    col = (await (await import('../src/seed.ts')).seed()).collectionId;
    watch = await import('../src/ingest/watch.ts');
    ({ getFile } = await import('../src/storage.ts'));
  });
  beforeEach(async () => {
    folder = await mkdtemp(join(dataDir, 'inbox-'));
    inbox = new watch.Inbox(folder, col, 5000, 0);
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('puts the pictures a note shows into it, and takes one nobody shows as a source', async () => {
    await save('Lamp.md', 'How the lamp is lit.\n\n![[lit.png]]\n');
    await save('attachments/lit.png', picture(1));
    await save('attachments/tower.png', picture(2));
    // Folders under the top one are collections; the notes of one lie as deep as they like.
    const [shared] = await sql<{ name: string }[]>`select name from collections where id = ${col}`;
    await save(`${shared!.name}/Notes/Fog.md`, 'The horn.\n\n![](pictures/horn.png)\n');
    await save(`${shared!.name}/Notes/pictures/horn.png`, picture(3));
    await save(`${shared!.name}/Notes/pictures/plan.png`, picture(4));
    expect(await looked()).toEqual([
      'Lamp.md',
      `${shared!.name}/Notes/Fog.md`,
      `${shared!.name}/Notes/pictures/plan.png`,
    ]);
    expect(await latest('Fog.md')).toContain(`data:image/png;base64,${picture(3).toString('base64')}`);
    // Beside the folders, only files of the top one itself are read, so this one shows a picture that is not there.
    expect(await latest('Lamp.md')).not.toContain('data:');
    expect(await looked()).toEqual([]);
  });

  it('reads a note again when a picture it shows comes after it, or is drawn anew', async () => {
    await save('Buoy.md', 'Where the buoys lie.\n\n![Chart](chart.png)\n');
    expect(await looked()).toEqual(['Buoy.md']);
    await save('chart.png', picture(5));
    expect(await looked()).toEqual(['Buoy.md']);
    expect(await latest('Buoy.md')).toContain(picture(5).toString('base64'));
    await save('chart.png', picture(60));
    expect(await looked()).toEqual(['Buoy.md']);
    expect(await latest('Buoy.md')).toContain(picture(60).toString('base64'));
    expect(await sql`select 1 from document_versions where filename = 'chart.png'`).toHaveLength(0);
  });

  it('gives a picture time to be claimed by a note that is still being copied', async () => {
    inbox = new watch.Inbox(folder, col, 5000, 60_000);
    await save('Old note.md', 'Nothing to see.\n');
    await save('mast.png', picture(7));
    expect(await looked()).toEqual(['Old note.md']);
    await save('Mast.md', '![[mast.png]]\n\nThe mast.\n');
    expect(await looked()).toEqual(['Mast.md']);
  });

  it('makes one source of the parts of a paper', async () => {
    await save('main.tex', '\\documentclass{article}\\begin{document}\\input{tide}\\end{document}');
    await save('tide.tex', 'The tide turns twice a day.');
    await save('refs.bib', '@book{a, title={Tides}}');
    expect(await looked()).toEqual(['main.tex']);
    expect(await latest('main.tex')).toContain('turns twice a day');
  });
});
