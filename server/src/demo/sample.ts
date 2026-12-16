/**
 * `cli sample load <dir> [--yes]`: puts the prepared demo wiki (examples/demo/sample, made by
 * `pnpm demo:snapshot`) into this installation, so that a first user can read it, search it
 * and open its sources before any model is configured.
 *
 * Into an empty installation only: a database that holds documents is refused, whatever the
 * flags. A database with the tables but no documents (a fresh install that has started once)
 * is emptied first when --yes says so. Then:
 *
 *   - the dump is loaded, and migrations newer than it are applied;
 *   - the demo's two accounts get their passwords from this installation: the administrator
 *     from KIWI_ADMIN_PASSWORD (in development, the documented default), the member from
 *     DEMO_MEMBER_PASSWORD or its documented default;
 *   - a pause left by the demo's cost cap is lifted;
 *   - the original files are unpacked into DATA_DIR and the search index is built from the
 *     database (keyword search; passages get vectors as well when an embedding model is set).
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { hashPassword } from '../auth/session.ts';
import { config } from '../config.ts';
import { migrate, sql } from '../db.ts';
import { DEMO_MEMBER } from '../eval/suite/search.ts';
import { currentPause, setPause } from '../pause.ts';
import { indexArticle, indexDocument, refreshIndices } from '../search/indexer.ts';
import { dropIndices, ensureIndices } from '../search/schema.ts';
import { mapLimit } from '../util/concurrency.ts';
import { errorMessage } from '../util/log.ts';

interface Manifest {
  files: Record<string, { bytes: number; sha256: string }>;
  documents?: number;
  pages?: number;
}

async function verified(dir: string, name: string, m: Manifest): Promise<Buffer> {
  const data = await readFile(join(dir, name));
  const want = m.files[name];
  if (!want || createHash('sha256').update(data).digest('hex') !== want.sha256)
    throw new Error(`${name} does not match the sample's manifest: the sample is incomplete or altered`);
  return data;
}

/**
 * The dump as SQL this connection pool can run: without psql's meta-commands (pg_dump 17
 * writes \restrict and \unrestrict), and without its emptying of the search path, which would
 * outlive the load on whichever pooled connection ran it (every name in the dump is qualified).
 */
const sqlOnly = (dump: string): string =>
  dump
    .split('\n')
    .filter((l) => !l.startsWith('\\') && !/^SELECT pg_catalog\.set_config\('search_path', '', false\);$/.test(l))
    .join('\n');

const untar = (file: string, into: string) =>
  new Promise<void>((ok, fail) => {
    const p = spawn('tar', ['-xzf', file, '-C', into], { stdio: 'inherit' });
    p.on('error', fail);
    p.on('exit', (code) => (code === 0 ? ok() : fail(new Error(`tar exited with ${code}`))));
  });

export async function loadSample(dir: string, yes: boolean): Promise<void> {
  const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')) as Manifest;
  const dump = await verified(dir, 'kiwi-demo.sql', manifest);
  await verified(dir, 'data.tar.gz', manifest);

  const [state] = await sql<{ tables: number; documents: string | null }[]>`
    select (select count(*)::int from pg_tables where schemaname = 'public') as tables, to_regclass('public.documents')::text as documents`;
  if (state!.documents) {
    const [n] = await sql<{ n: number }[]>`select count(*)::int as n from documents`;
    if (n!.n > 0)
      throw new Error(`this database already holds ${n!.n} documents; the sample goes only into an empty installation`);
  }
  if (state!.tables > 0) {
    if (!yes)
      throw new Error(
        'this database has tables (an installation that has started, with no documents yet): run again with --yes to replace them with the sample',
      );
    await sql.unsafe('drop schema public cascade; create schema public;');
  }
  // One transaction: a load that stops half way leaves the database as it was.
  await sql.begin((tx) => tx.unsafe(sqlOnly(dump.toString('utf8'))));
  await migrate();

  const admin = process.env.KIWI_ADMIN_PASSWORD?.trim() || (process.env.NODE_ENV === 'production' ? '' : 'kiwi-admin');
  if (!admin) throw new Error('KIWI_ADMIN_PASSWORD is not set; it becomes the password of the sample administrator');
  await sql`update users set password_hash = ${await hashPassword(admin)} where login = 'admin'`;
  await sql`update users set password_hash = ${await hashPassword(process.env.DEMO_MEMBER_PASSWORD || 'kiwi-demo')} where login = ${DEMO_MEMBER}`;
  await sql`delete from sessions`;
  const pause = await currentPause();
  if (pause?.reason.startsWith('demo cost cap')) await setPause(false, { id: null, name: 'sample' });

  await mkdir(config.dataDir, { recursive: true });
  await untar(join(dir, 'data.tar.gz'), config.dataDir);

  await dropIndices();
  await ensureIndices();
  const docs = await sql<{ id: string }[]>`select id from documents`;
  await mapLimit(docs, 4, (d) => indexDocument(d.id, { refresh: false }).then(() => undefined));
  const arts = await sql<{ id: string }[]>`select id from articles`;
  await mapLimit(arts, 4, (a) => indexArticle(a.id, { refresh: false }));
  await refreshIndices();
  console.log(
    `loaded the demo wiki: ${docs.length} documents, ${arts.length} pages, files in ${config.dataDir}, index ${config.indexPrefix}`,
  );
}

export async function sampleCommand(args: string[]): Promise<number> {
  if (args[0] !== 'load' || !args[1]) {
    console.log('usage: cli sample load <dir> [--yes]');
    return 2;
  }
  try {
    await loadSample(resolve(args[1]), args.includes('--yes'));
    return 0;
  } catch (e) {
    // A refusal (a database with sources in it, a sample that does not match its manifest) is an answer, not a crash.
    console.error(`sample not loaded: ${errorMessage(e)}`);
    return 1;
  }
}
