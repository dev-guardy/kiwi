/**
 * A wiki of ten thousand documents without writing one: see README.md in this folder.
 *
 *   npm run bench -- fill [--docs 10000] [--seed 20261207]    make the database and the indices, and fill them
 *   npm run bench -- social [--docs 10000]                     write the blog and the community again (a fill does it already)
 *   npm run bench -- measure [--runs 5]                        time every read as a guest, a member of some groups, an administrator
 *   npm run bench -- env                                       print the environment a server needs to run against the bench
 *   npm run bench -- drop                                      remove the database and the indices
 *
 * The bench has its own database and its own index prefix, both derived here and set before
 * any module of the application is loaded, so nothing in it can touch the wiki you work on.
 */
const [command, ...args] = process.argv.slice(2);
const flag = (name: string, fallback: number) =>
  args.includes(`--${name}`) ? Number(args[args.indexOf(`--${name}`) + 1]) : fallback;

const base = new URL(process.env.DATABASE_URL ?? 'postgres://kiwi:kiwi@127.0.0.1:54329/kiwi');
const database = process.env.BENCH_DATABASE ?? 'kiwi_bench';
if (database === base.pathname.slice(1))
  throw new Error('the bench needs a database of its own: BENCH_DATABASE names the one in DATABASE_URL');
const maintenance = new URL(base);
maintenance.pathname = '/postgres';
base.pathname = `/${database}`;
process.env.DATABASE_URL = base.toString();
// Not "kiwi_…": dropping one wiki's indices must never match another's.
process.env.INDEX_PREFIX = process.env.BENCH_INDEX_PREFIX ?? 'bench_kiwi';
// The bench is a Korean wiki that guests can read; no model is ever called.
process.env.CONTENT_LANG = 'ko';
process.env.GUEST_ACCESS = 'on';
for (const name of ['LLM_BASE_URL', 'LLM_MODEL', 'EMBEDDING_BASE_URL', 'RERANK_BASE_URL', 'VISION_MODEL', 'WATCH_DIR'])
  delete process.env[name];

const { default: postgres } = await import('postgres');
const { config } = await import('../src/config.ts');

async function dropAll(): Promise<void> {
  const admin = postgres(maintenance.toString(), { max: 1, onnotice: () => {} });
  await admin.unsafe(`drop database if exists ${database} with (force)`);
  await admin.end();
  const { dropIndices } = await import('../src/search/schema.ts');
  await dropIndices();
}

/** The blog and the community over the pages there are: one connection, for its temporary table. */
async function social(docs: number): Promise<void> {
  const { fillSocial } = await import('./social.ts');
  const db = postgres(base.toString(), { max: 1, onnotice: () => {} });
  console.table(await fillSocial(db, docs));
  await db.end();
}

switch (command) {
  case 'fill': {
    const docs = flag('docs', 10_000);
    const started = Date.now();
    await dropAll();
    const admin = postgres(maintenance.toString(), { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${database}`);
    // Rows arrive table by table, not parent before child; the checks are put back when the fill is done.
    await admin.unsafe(`alter database ${database} set session_replication_role = replica`);
    await admin.end();
    const { migrate, sql } = await import('../src/db.ts');
    await migrate();
    const { ensureIndices, INDEX } = await import('../src/search/schema.ts');
    const { os } = await import('../src/search/os.ts');
    await ensureIndices();
    // Nothing reads the indices while they fill: no refreshes until the end.
    await os('PUT', `/${INDEX.pages},${INDEX.passages},${INDEX.suggest}/_settings`, {
      index: { refresh_interval: '-1' },
    });
    const { fill } = await import('./fill.ts');
    const db = postgres(base.toString(), { max: 48, onnotice: () => {} });
    const counts = await fill(
      db,
      {
        docs,
        seed: flag('seed', 20261207),
        vectorEvery: flag('vector-every', 8),
        dims: config.embedding.dims,
        index: INDEX,
        searchUrl: config.opensearchUrl,
      },
      (line) => console.log(line),
    );
    await db.end();
    await os('PUT', `/${INDEX.pages},${INDEX.passages},${INDEX.suggest}/_settings`, {
      index: { refresh_interval: '1s' },
    });
    await os('POST', `/${INDEX.pages},${INDEX.passages},${INDEX.suggest}/_refresh`);
    await sql.unsafe(`alter database ${database} reset session_replication_role`);
    // What the pipeline keeps as it goes: how many pages link to each page.
    await sql`
      update articles a set inlinks = l.n
      from (select x.id, count(*)::int as n from links l join articles x on x.topic_id = l.to_topic_id group by x.id) l where l.id = a.id`;
    await sql.unsafe('analyze');
    await sql.end();
    console.table(counts);
    await social(docs);
    console.log(`filled in ${Math.round((Date.now() - started) / 1000)}s`);
    break;
  }
  case 'social':
    await social(flag('docs', 10_000));
    break;
  case 'measure': {
    const { measure } = await import('./measure.ts');
    await measure(flag('runs', 5));
    break;
  }
  case 'env':
    // For running the API against the bench: PORT=4121 env $(npm run -s bench -- env) npx tsx src/main-api.ts
    console.log(
      [
        `DATABASE_URL=${process.env.DATABASE_URL}`,
        `INDEX_PREFIX=${process.env.INDEX_PREFIX}`,
        'CONTENT_LANG=ko',
        'DEFAULT_LOCALE=ko',
        'GUEST_ACCESS=on',
        'PATROL_MINUTES=0',
      ].join(' '),
    );
    break;
  case 'drop':
    await dropAll();
    console.log(`dropped database ${database} and indices ${process.env.INDEX_PREFIX}_*`);
    break;
  default:
    console.log(
      'usage: bench <fill [--docs n] [--seed n] [--vector-every n] | social [--docs n] | measure [--runs n] | env | drop>',
    );
}
