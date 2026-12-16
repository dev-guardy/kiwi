/**
 * `pnpm demo:snapshot`: packs the finished demo wiki into examples/demo/sample, so that a new
 * installation can show it before any model is configured (`pnpm demo:sample`).
 *
 *   kiwi-demo.sql   the demo database as plain SQL (pg_dump, one row per line): the definition
 *                     of every table, and the rows of only those in WITH_DATA below
 *   data.tar.gz       the demo's data directory: the original files, pictures and thumbnails,
 *                     and the run record (demo-run.json); not the evaluation reports. Entries
 *                     carry no owner name
 *   manifest.json     what the snapshot was made from, what it holds, what was left out, and
 *                     checksums
 *
 * The sample is published with the repository, so what goes in is chosen, not what is left out:
 * a table added tomorrow travels with its definition only until someone adds it here. Rows that
 * are made by use or say something about the machine and its people stay home: sign-ins and
 * sessions, the task queue, model calls and spend, search and click logs, page-view counts,
 * settings, deletion records, embedding caches. The two accounts are the demo's own (`admin`,
 * `demo-member`) and leave without a password hash; loading the sample sets both passwords.
 * Before anything is written the dump is checked for what must never be in it (CHECKS: a hash,
 * a path of this machine, an address, a key, an e-mail address, this machine's name and its
 * user's); scripts/check-publish.mjs runs the same kind of check on the published file.
 *
 * pg_dump must match the server's major version: PG_DUMP names one (e.g. a PostgreSQL 17
 * client's pg_dump); without it, the one inside the development PostgreSQL container is used
 * (docker compose exec, which starts and changes nothing).
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { hostname, userInfo } from 'node:os';
import { join } from 'node:path';
import { assertNotDevelopment, DEMO, postgres, ROOT, run } from './lib/env.mts';

/** The tables whose rows the sample carries: the wiki as its readers see it, with its sources, history and evidence. */
export const WITH_DATA = [
  'schema_migrations',
  // who may read what: the demo's two accounts, its audiences and collections
  'users',
  'audiences',
  'collections',
  // the sources: documents, their versions and passages, what was read from them and how they relate
  'documents',
  'document_versions',
  'document_profiles',
  'document_memos',
  'document_relations',
  'relation_judgements',
  'segments',
  'version_segments',
  'version_removed',
  'passage_quality',
  'media',
  // the pages: topics, pages, revisions, citations and links, and what the agents decided and proposed
  'topics',
  'topic_names',
  'topic_evidence',
  'topic_relations',
  'articles',
  'article_names',
  'revisions',
  'citations',
  'links',
  'claim_support',
  'proposals',
  'proposal_reviews',
  'editorial_decisions',
  'plan_decisions',
  'concept_twins',
  'mention_judgements',
  'disagreement_reviews',
  'editor_profiles',
  'editor_profile_history',
  'discovery_rounds',
  // the change feed a reader sees (what was added and written, by the demo's accounts or the agents)
  'events',
];

/** The demo's accounts: no other may be in the sample. */
const ACCOUNTS = ['admin', 'demo-member'];

/** A password hash as hashPassword writes it (auth/session.ts). It leaves as an empty string. */
const HASH = /'scrypt\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+'/g;

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** What the published dump must never contain. The column `password_hash` is the only "password" in it. */
export const CHECKS: Array<{ test: RegExp; why: string }> = [
  { test: /password(?!_hash\b)/i, why: 'the word password (other than the column password_hash)' },
  { test: /scrypt\$/, why: 'a password hash' },
  { test: /\/(Users|home|private|tmp|var|opt|root|mnt|Volumes)\/|[A-Za-z]:\\\\/, why: 'a path of a machine' },
  { test: /\b(localhost|127\.0\.0\.1|0\.0\.0\.0)\b|\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/, why: 'a host address' },
  { test: /[a-z][a-z0-9+.-]*:\/\//i, why: 'an address (URL)' },
  { test: /\bsk-[A-Za-z0-9_-]{8,}|\bBearer\s+[A-Za-z0-9._-]{8,}|-----BEGIN [A-Z ]*PRIVATE KEY/, why: 'a key or token' },
  { test: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/, why: 'an e-mail address' },
  ...[hostname().split('.')[0]!, userInfo().username]
    .filter((s) => s.length >= 4)
    .map((s) => ({ test: new RegExp(`\\b${escaped(s)}\\b`, 'i'), why: "this machine's name or its user's" })),
];

const OUT = join(ROOT, 'examples/demo/sample');
assertNotDevelopment();
const record = join(DEMO.dataDir, 'demo-run.json');
if (!existsSync(record)) throw new Error('no finished demo to pack: run pnpm demo first');
const runInfo = JSON.parse(readFileSync(record, 'utf8')) as {
  complete: boolean;
  models: { llm: string };
  capped?: { reason: string };
};
if (!runInfo.complete) console.warn('warning: the demo run did not finish; the sample holds what it wrote');

const sql = postgres(DEMO.database);
const tables = (await sql.unsafe(`select tablename as name from pg_tables where schemaname = 'public' order by 1`)).map(
  (r) => String(r.name),
);
const missing = WITH_DATA.filter((t) => !tables.includes(t));
if (missing.length) console.warn(`not in this database (left out): ${missing.join(', ')}`);
const kept = WITH_DATA.filter((t) => tables.includes(t));
const without = tables.filter((t) => !kept.includes(t));

// A kept row may not point at a row left behind: the constraint would refuse the load.
const refs = await sql.unsafe(`select src.relname as src, dst.relname as dst, a.attname as col
  from pg_constraint k join pg_class src on src.oid = k.conrelid join pg_class dst on dst.oid = k.confrelid
  join pg_namespace n on n.oid = src.relnamespace join pg_attribute a on a.attrelid = k.conrelid and a.attnum = k.conkey[1]
  where k.contype = 'f' and n.nspname = 'public'`);
for (const r of refs) {
  const [src, dst, col] = [String(r.src), String(r.dst), String(r.col)];
  if (!kept.includes(src) || kept.includes(dst)) continue;
  const [n] = await sql.unsafe(`select count(*)::int as n from "${src}" where "${col}" is not null`);
  if (Number(n?.n) > 0)
    throw new Error(
      `${src}.${col} points at ${dst}, whose rows the sample does not carry: add ${dst} to WITH_DATA or leave ${src} out`,
    );
}
const accounts = await sql.unsafe(`select login, oidc_issuer, oidc_sub from users`);
const strangers = accounts.filter((a) => !ACCOUNTS.includes(String(a.login)) || a.oidc_issuer || a.oidc_sub);
if (strangers.length)
  throw new Error(
    `the demo database has accounts other than the demo's (${strangers.length}): the sample carries only ${ACCOUNTS.join(' and ')}`,
  );
const counts: Record<string, number> = {};
for (const t of kept) counts[t] = Number((await sql.unsafe(`select count(*)::int as n from "${t}"`))[0]?.n ?? 0);
const [about] =
  await sql.unsafe(`select (select count(*)::int from documents) as documents, (select count(*)::int from articles where status <> 'retired') as pages,
  (select coalesce(sum(cost_usd), 0)::float from llm_calls where purpose <> 'eval.judge') as cost_usd, (select max(name) from schema_migrations) as migration`);
await sql.end();

// The database, through pg_dump: every definition, the rows of the kept tables only.
const flags = [
  '--no-owner',
  '--no-privileges',
  '--inserts',
  '--rows-per-insert=200',
  ...without.map((t) => `--exclude-table-data=public.${t}`),
];
const [cmd, args] = process.env.PG_DUMP
  ? [process.env.PG_DUMP, [...flags, '-d', `${DEMO.pg}/${DEMO.database}`]]
  : [
      'docker',
      [
        'compose',
        '-f',
        'compose.dev.yaml',
        'exec',
        '-T',
        'postgres',
        'pg_dump',
        '-U',
        'kiwi',
        '-d',
        DEMO.database,
        ...flags,
      ],
    ];
const dump = spawn(cmd, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'] });
const chunks: Buffer[] = [];
dump.stdout!.on('data', (c: Buffer) => chunks.push(c));
if ((await new Promise<number>((resolve) => dump.on('exit', (code) => resolve(code ?? 1)))) !== 0)
  throw new Error('pg_dump failed');
let hashes = 0;
const text = Buffer.concat(chunks)
  .toString('utf8')
  .split('\n')
  // psql's meta-commands (\restrict with a random key, pg_dump 17) and the version banner: not SQL, and not the same twice.
  .filter((l) => !l.startsWith('\\') && !/^-- Dumped (from database|by pg_dump) version/.test(l))
  .join('\n')
  .replace(HASH, () => {
    hashes++;
    return "''";
  });
const found = CHECKS.filter((c) => c.test.test(text));
if (found.length) throw new Error(`the dump holds ${found.map((c) => c.why).join('; ')}: nothing was written`);

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });
const dumpFile = join(OUT, 'kiwi-demo.sql');
await writeFile(dumpFile, text);

// The data directory: originals, pictures, thumbnails and the run record, with no owner names.
const dataFile = join(OUT, 'data.tar.gz');
const plain =
  process.platform === 'darwin'
    ? ['--no-mac-metadata', '--no-xattrs', '--uid', '0', '--gid', '0', '--uname', '', '--gname', ''] // bsdtar; without the Mac's own metadata
    : ['--owner=0', '--group=0', '--numeric-owner']; // GNU tar
if ((await run('tar', [...plain, '-czf', dataFile, '--exclude', './eval', '-C', DEMO.dataDir, '.'])) !== 0)
  throw new Error('tar failed');

const sha = async (f: string) =>
  createHash('sha256')
    .update(await readFile(f))
    .digest('hex');
const manifest = {
  about:
    'The KiWi demo wiki, written from the fictional demo corpus in examples/demo. Load it with `pnpm demo:sample` (docs/DEMO.md).',
  made_at: new Date().toISOString(),
  writer_model: runInfo.models.llm,
  complete: runInfo.complete,
  ...(runInfo.capped ? { capped: runInfo.capped.reason } : {}),
  ...about,
  rows: counts,
  definitions_only: without,
  scrubbed: `${hashes} password hash(es) replaced by an empty string`,
  files: {
    'kiwi-demo.sql': { bytes: (await stat(dumpFile)).size, sha256: await sha(dumpFile) },
    'data.tar.gz': { bytes: (await stat(dataFile)).size, sha256: await sha(dataFile) },
  },
};
await writeFile(join(OUT, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(
  `packed ${about?.documents} documents and ${about?.pages} pages into ${OUT}: rows of ${kept.length} tables, definitions only of ${without.length} (${hashes} password hashes left out)`,
);
console.log(
  `  kiwi-demo.sql ${manifest.files['kiwi-demo.sql'].bytes} bytes, data.tar.gz ${manifest.files['data.tar.gz'].bytes} bytes`,
);
