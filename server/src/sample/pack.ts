/**
 * `cli sample save <dir> --lang <en|ko> [--about "…"]`: the wiki of this installation written down as a sample, for
 * `examples/sample/<lang>`:
 *
 *   rows.jsonl.gz    the rows of the tables a sample carries (tables.ts): a line naming a table and its columns, then a
 *                    line for each row
 *   files/, media/   the original files and the pictures taken from them, under their storage keys
 *   manifest.json    what it holds and what it was made from
 *
 * It is published with the repository, so it is made of a wiki made for it: everything in the shared collection, read by
 * everyone, one administrator and nobody else. Anything more is refused. What names this installation leaves as a
 * placeholder that the loading installation fills in (place.ts): its administrator, its collection, its agents.
 * scripts/check-publish.mjs looks through what was written for what must never be published.
 */
import { createHash } from 'node:crypto';
import { copyFile, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { ALL_AUDIENCE_ID } from '../auth/acl.ts';
import { config } from '../config.ts';
import { sql } from '../db.ts';
import type { Locale } from '../i18n/index.ts';
import { CARRIED } from './tables.ts';

export const MANIFEST = 'manifest.json';
export const ROWS = 'rows.jsonl.gz';

export interface Manifest {
  format: 1;
  lang: Locale;
  about: string;
  made_at: string;
  writer_model: string;
  documents: number;
  pages: number;
  /** The newest migration of the schema the rows were taken from. */
  migration: string;
  rows: { bytes: number; sha256: string; tables: Record<string, number> };
  /** Storage keys, which name the content by its hash, with the sizes. */
  files: Record<string, number>;
}

/** What stands for something of the installation. */
export const THE_ADMIN = '{{sample:admin}}';
export const THE_COLLECTION = '{{sample:collection}}';
export const theAgent = (preset: string) => `{{sample:agent:${preset}}}`;

export interface Column {
  table: string;
  name: string;
}
/** The columns whose values a row brings itself: not those the database numbers or works out. */
export const ownColumns = (tables: readonly string[]) => sql<Column[]>`
  select table_name as "table", column_name as name from information_schema.columns
  where table_schema = 'public' and table_name = any(${tables as string[]}) and is_identity = 'NO' and is_generated = 'NEVER'
    and coalesce(column_default, '') not like 'nextval(%'
  order by table_name, ordinal_position`;

/** Rows that stay behind although their table goes along. */
const ONLY: Partial<Record<(typeof CARRIED)[number], string>> = {
  // A vote of the agents is part of the discussion; a reader's says who looked at the wiki.
  votes: `voter in (select id from editor_profiles)`,
};

const count = async (query: string) => Number((await sql.unsafe(query))[0]?.n ?? 0);

async function mayBePublished(): Promise<void> {
  const refuse = (why: string) => {
    throw new Error(`this wiki is not one a sample is made of: ${why}`);
  };
  const people = await count(`select count(*)::int as n from users`);
  if (people !== 1) refuse(`it has ${people} accounts, and a sample is made with the administrator's alone`);
  if ((await count(`select count(distinct collection_id)::int as n from documents`)) > 1)
    refuse('its sources are in several collections');
  if (await count(`select count(*)::int as n from documents where audience_id <> '${ALL_AUDIENCE_ID}' or level > 0`))
    refuse('some of its sources are not for everyone');
  const waiting = await count(
    `select count(*)::int as n from tasks where status in ('queued', 'running') and lane in ('model', 'intake')`,
  );
  if (waiting) console.warn(`warning: ${waiting} tasks are not done; the sample holds what there is now`);
}

export async function saveSample(into: string, lang: Locale, about: string): Promise<Manifest> {
  await mayBePublished();
  const stands = new Map<string, string>();
  for (const u of await sql<{ id: string }[]>`select id from users`) stands.set(u.id, THE_ADMIN);
  for (const c of await sql<{ id: string }[]>`select distinct collection_id as id from documents`)
    stands.set(c.id, THE_COLLECTION);
  for (const a of await sql<{ id: string; preset: string | null }[]>`select id, preset from editor_profiles`)
    stands.set(a.id, theAgent(a.preset ?? 'general'));
  const named = new RegExp([...stands.keys()].map((id) => `\\b${id}\\b`).join('|'), 'g');

  // task_id names a task of this installation's queue, which stays here.
  const columns = (await ownColumns(CARRIED)).filter((c) => c.name !== 'task_id');
  const keys = await sql<Column[]>`
    select c.relname as "table", a.attname as name from pg_index i join pg_class c on c.oid = i.indrelid
    join pg_attribute a on a.attrelid = c.oid and a.attnum = any(i.indkey)
    where i.indisprimary and c.relnamespace = 'public'::regnamespace order by c.relname, array_position(i.indkey::int[], a.attnum::int)`;
  const lines: string[] = [];
  const tables: Record<string, number> = {};
  for (const table of CARRIED) {
    const own = columns.filter((c) => c.table === table).map((c) => c.name);
    const order = keys.filter((k) => k.table === table).map((k) => `t."${k.name}"`);
    const rows = await sql.unsafe<{ row: string }[]>(
      `select row_to_json(x)::text as row from (
         select ${own.map((c) => `t."${c}"`).join(', ')} from "${table}" t
         ${ONLY[table] ? `where ${ONLY[table]}` : ''} order by ${order.join(', ') || '1'}) x`,
    );
    if (rows.length === 0) continue;
    tables[table] = rows.length;
    lines.push(
      JSON.stringify({ table, columns: own }),
      ...rows.map((r) => r.row.replace(named, (id) => stands.get(id)!)),
    );
  }
  const packed = gzipSync(`${lines.join('\n')}\n`, { level: 9 });

  await rm(into, { recursive: true, force: true });
  await mkdir(into, { recursive: true });
  await writeFile(join(into, ROWS), packed);
  const stored = await sql<{ key: string }[]>`
    select storage_key as key from document_versions union select storage_key from media order by 1`;
  const files: Record<string, number> = {};
  for (const { key } of stored) {
    const to = join(into, key);
    await mkdir(dirname(to), { recursive: true });
    await copyFile(resolve(config.dataDir, key), to);
    files[key] = (await stat(to)).size;
  }
  const [about_] = await sql<{ documents: number; pages: number; migration: string; model: string | null }[]>`
    select (select count(*)::int from documents) as documents,
           (select count(*)::int from articles where status <> 'retired') as pages,
           (select max(name) from schema_migrations) as migration,
           (select model from revisions where model is not null group by model order by count(*) desc limit 1) as model`;
  const manifest: Manifest = {
    format: 1,
    lang,
    about,
    made_at: new Date().toISOString(),
    writer_model: about_!.model ?? '',
    documents: about_!.documents,
    pages: about_!.pages,
    migration: about_!.migration,
    rows: { bytes: packed.length, sha256: createHash('sha256').update(packed).digest('hex'), tables },
    files,
  };
  await writeFile(join(into, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}
