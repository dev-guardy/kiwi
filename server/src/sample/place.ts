/**
 * A finished wiki put into a new installation, so that whoever just started it can read, search and open sources before
 * they have a model or a file of their own, and taken out again when they want to begin with nothing in it.
 *
 * It goes only into an installation that holds no wiki yet, in one transaction, and it is cleared away only while it is
 * all the wiki there is. Between the two it is a wiki like any other: once files are added, its sources are removed one
 * by one like any source.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { ensureSeats } from '../agents/roster.ts';
import { defaultAgent } from '../agents/store.ts';
import { sql, type Tx } from '../db.ts';
import { dropStored } from '../ingest/remove.ts';
import { CASES_READING } from '../records/read.ts';
import { resultCache, suggestCache } from '../search/cache.ts';
import { seed } from '../seed.ts';
import { changeSetting, forgetSetting } from '../settings.ts';
import { putFile } from '../storage.ts';
import { LOADED, type Loaded, loadedSample } from './loaded.ts';
import { MANIFEST, type Manifest, ownColumns, ROWS, THE_ADMIN, THE_COLLECTION, theAgent } from './pack.ts';
import { CARRIED, OF_USE } from './tables.ts';

/** Where the samples of this copy of KiWi are: beside the server's sources, in the repository and in the image. */
const SAMPLES = resolve(process.env.KIWI_SAMPLES || resolve(import.meta.dirname, '../../../examples/sample'));

/** Why a sample cannot be loaded or cleared: said to an administrator in their language (`sample.trouble.*`). */
export class SampleRefused extends Error {
  constructor(public readonly why: 'none' | 'broken' | 'notEmpty' | 'mixed' | 'notLoaded') {
    super(
      {
        none: 'there is no such sample',
        broken: 'the sample is incomplete or altered: it does not match its manifest',
        notEmpty: 'this installation holds a wiki already; a sample goes only into an empty one',
        mixed: 'files were added beside the sample, so it can no longer be cleared away as a whole',
        notLoaded: 'no sample is loaded',
      }[why],
    );
  }
}

async function manifestIn(dir: string): Promise<Manifest | null> {
  const m = await readFile(join(dir, MANIFEST), 'utf8').then(
    (text) => JSON.parse(text) as Manifest,
    () => null,
  );
  return m?.format === 1 ? m : null;
}

/** The samples that came with this copy. */
export async function samples(): Promise<Manifest[]> {
  if (!existsSync(SAMPLES)) return [];
  const names = (await readdir(SAMPLES)).sort();
  return (await Promise.all(names.map((n) => manifestIn(join(SAMPLES, n))))).filter((m) => m !== null);
}

/** Whether there is no wiki here yet: nothing read in, nothing filed, nothing written. */
export async function isEmptyWiki(tx: Tx | typeof sql = sql): Promise<boolean> {
  const [row] = await tx<{ empty: boolean }[]>`
    select not exists (select 1 from documents) and not exists (select 1 from folders) and not exists (select 1 from articles)
       and not exists (select 1 from community_threads) and not exists (select 1 from trashed_sources) as empty`;
  return !!row?.empty;
}

/** Whether the sample is all there is: nothing was added to it since, or put in the trash. */
export async function onlySample(loaded: Loaded, tx: Tx | typeof sql = sql): Promise<boolean> {
  const [row] = await tx<{ only: boolean }[]>`
    select not exists (select 1 from document_versions where created_at > ${loaded.loaded_at})
       and not exists (select 1 from trashed_sources) as only`;
  return !!row?.only;
}

interface Rows {
  table: string;
  columns: string[];
  /** The rows as one JSON array, never parsed here: numbers and dates pass from one database to the other as written. */
  json: string;
}

/** The tables of a sample's rows, with what stands for an installation's own filled in. Pure. */
export function rowsOf(text: string, stands: ReadonlyMap<string, string>, otherwise: string): Rows[] {
  const out: Rows[] = [];
  let rows: string[] = [];
  let head: Pick<Rows, 'table' | 'columns'> | undefined;
  const done = () => {
    if (head) out.push({ ...head, json: `[${rows.join(',')}]` });
    rows = [];
  };
  for (const line of text.split('\n')) {
    if (!line) continue;
    if (line.startsWith('{"table":')) {
      done();
      head = JSON.parse(line) as Pick<Rows, 'table' | 'columns'>;
    } else rows.push(line.replace(/\{\{sample:[a-z_:]+\}\}/g, (name) => stands.get(name) ?? otherwise));
  }
  done();
  return out;
}

/** Rows that go in only where what they name is here: work done at a seat this installation does not have. */
const WHERE_HERE: Record<string, string> = { agent_events: 'where agent_id in (select id from agents)' };

/** What the placeholders of a sample stand for here; an agent this installation does not have is its default one. */
async function standsHere(by: string, tx: Tx): Promise<{ stands: Map<string, string>; otherwise: string }> {
  const { collectionId } = await seed();
  const general = await defaultAgent();
  await ensureSeats();
  const stands = new Map([
    [THE_ADMIN, by],
    [THE_COLLECTION, collectionId],
  ]);
  const agents = await tx<{ id: string; preset: string }[]>`
    select distinct on (preset) id, preset from editor_profiles where preset is not null order by preset, created_at`;
  for (const a of agents) stands.set(theAgent(a.preset), a.id);
  return { stands, otherwise: general.id };
}

/** The sample `lang`, or the one in a directory, put in as the work of the administrator `by`. The index is the caller's to fill. */
export async function loadSample(from: { lang: string } | { dir: string }, by: string): Promise<Loaded> {
  let dir = 'dir' in from ? from.dir : undefined;
  if ('lang' in from && (await samples()).some((m) => m.lang === from.lang)) dir = join(SAMPLES, from.lang);
  const manifest = dir ? await manifestIn(dir) : null;
  if (!dir || !manifest) throw new SampleRefused('none');
  const packed = await readFile(join(dir, ROWS)).catch(() => Buffer.alloc(0));
  if (createHash('sha256').update(packed).digest('hex') !== manifest.rows.sha256) throw new SampleRefused('broken');
  if (!(await isEmptyWiki())) throw new SampleRefused('notEmpty');

  // The files first: a row never names a file that is not there. A key names its content, so a load that stops leaves
  // nothing that a second one would not write again.
  const inside = dir;
  for (const key of Object.keys(manifest.files)) {
    const path = resolve(inside, key);
    if (!path.startsWith(resolve(inside) + sep)) throw new SampleRefused('broken');
    const data = await readFile(path).catch(() => undefined);
    if (!data || !key.includes(createHash('sha256').update(data).digest('hex'))) throw new SampleRefused('broken');
    await putFile(key, data);
  }

  const loaded = await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtextextended('kiwi:sample', 0))`;
    if (!(await isEmptyWiki(tx))) throw new SampleRefused('notEmpty');
    const { stands, otherwise } = await standsHere(by, tx);
    // Boards the community named for itself on nothing: the sample brings its own.
    await tx`delete from community_boards`;
    const here = await ownColumns(CARRIED);
    for (const { table, columns, json } of rowsOf(gunzipSync(packed).toString('utf8'), stands, otherwise)) {
      if (!(CARRIED as readonly string[]).includes(table)) throw new SampleRefused('broken');
      // A column that is gone since the sample was made is left out; one that is new takes its default.
      const both = columns.filter((c) => here.some((h) => h.table === table && h.name === c)).map((c) => `"${c}"`);
      await tx.unsafe(
        `insert into "${table}" (${both.join(', ')}) select ${both.join(', ')} from json_populate_recordset(null::"${table}", $1::text::json)
         ${WHERE_HERE[table] ?? ''}`,
        [json],
      );
    }
    await markRead(tx);
    const [now] = await tx<{ at: Date }[]>`select clock_timestamp() as at`;
    const value: Loaded = {
      lang: manifest.lang,
      documents: manifest.documents,
      pages: manifest.pages,
      loaded_at: now!.at.toISOString(),
    };
    await changeSetting(tx, [LOADED, value], by);
    return value;
  });
  forget();
  return loaded;
}

/**
 * What agents would read again by themselves is marked as read. A sample is a finished wiki: loaded, it had fifty tasks
 * waiting for a model, and whoever then connected one paid for reading the sample before a file of their own.
 */
async function markRead(tx: Tx): Promise<void> {
  await tx`
    insert into record_readings (version_id, reading)
    select current_version_id, ${CASES_READING} from documents where current_version_id is not null
    on conflict (version_id) do nothing`;
  await tx`
    insert into claim_reads (content_type, content_id, revision_id)
    select case when t.kind = 'post' then 'post' else 'page' end, a.id, a.current_revision_id
    from articles a join topics t on t.id = a.topic_id where a.current_revision_id is not null
    on conflict (content_type, content_id) do update set revision_id = excluded.revision_id`;
  await tx`
    insert into claim_reads (content_type, content_id)
    select 'answer', id from comments where target_type = 'thread' and role = 'answer' and author_type = 'agent'
    on conflict (content_type, content_id) do update set read_at = now()`;
}

/** Take the sample out: every row and file of the wiki it is, and nothing of the installation (accounts, settings, agents). The index is the caller's to empty. */
export async function clearSample(by: string): Promise<void> {
  const loaded = await loadedSample();
  if (!loaded) throw new SampleRefused('notLoaded');
  const files = await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtextextended('kiwi:sample', 0))`;
    // Nothing is added between the look and the clearing.
    await tx`lock table documents, document_versions in share row exclusive mode`;
    if (!(await onlySample(loaded, tx))) throw new SampleRefused('mixed');
    const stored = await tx<{ key: string }[]>`
      select storage_key as key from document_versions union select storage_key from media`;
    // The next round of the patrol is on the queue, and goes on by itself (compile/patrol.ts, schedulePatrol).
    await tx`delete from tasks where kind <> 'patrol'`;
    const tables = [...CARRIED, ...OF_USE].filter((t) => t !== 'tasks');
    await tx.unsafe(`truncate ${tables.map((t) => `"${t}"`).join(', ')}`);
    await changeSetting(tx, [LOADED, undefined], by);
    return stored.map((s) => s.key);
  });
  forget();
  await dropStored(files);
}

const forget = () => {
  forgetSetting(LOADED);
  resultCache.clear();
  suggestCache.clear();
};
