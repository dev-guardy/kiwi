/** `cli sample load|clear|save` (place.ts, pack.ts). */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { ensureCast } from '../agents/cast.ts';
import { ensureAgents } from '../agents/store.ts';
import { migrate, sql } from '../db.ts';
import { isLocale } from '../i18n/index.ts';
import { emptyIndex, reindexAll } from '../search/rebuild.ts';
import { ensureIndices } from '../search/schema.ts';
import { seed } from '../seed.ts';
import { errorMessage } from '../util/log.ts';
import { saveSample } from './pack.ts';
import { clearSample, loadSample } from './place.ts';

const USAGE =
  'usage: cli sample load <en|ko|dir> | sample clear | sample save <dir> --lang <en|ko> --about "what it holds"';

/** Whose work a sample is here: the first administrator. */
async function administrator(): Promise<string> {
  const [a] = await sql<{ id: string }[]>`select id from users where is_admin order by created_at, id limit 1`;
  if (!a)
    throw new Error(
      'this installation has no administrator yet: open the site and make one, or set KIWI_ADMIN_PASSWORD',
    );
  return a.id;
}

async function run([what, where, ...rest]: string[]): Promise<number> {
  const option = (name: string) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined);
  if (what === 'save' && where) {
    const lang = option('--lang');
    const about = option('--about');
    if (!isLocale(lang) || !about) return usage();
    const m = await saveSample(resolve(where), lang, about);
    const rows = Object.values(m.rows.tables).reduce((a, b) => a + b, 0);
    console.log(
      `saved ${m.documents} sources and ${m.pages} pages to ${resolve(where)}: ${rows} rows (${m.rows.bytes} bytes), ${Object.keys(m.files).length} files`,
    );
    return 0;
  }
  if (what === 'load' && where) {
    await migrate();
    await seed();
    await ensureAgents();
    await ensureCast();
    const loaded = await loadSample(
      existsSync(resolve(where)) ? { dir: resolve(where) } : { lang: where },
      await administrator(),
    );
    await ensureIndices();
    const n = await reindexAll();
    console.log(`loaded the sample: ${n.documents} sources, ${loaded.pages} pages`);
    return 0;
  }
  if (what === 'clear') {
    await clearSample(await administrator());
    await emptyIndex();
    console.log('the sample is cleared away: the wiki is empty');
    return 0;
  }
  return usage();
}

const usage = () => {
  console.log(USAGE);
  return 2;
};

export const sampleCommand = (args: string[]): Promise<number> =>
  run(args).catch((e) => {
    // A refusal (a database with sources in it, a sample that does not match its manifest) is an answer, not a crash.
    console.error(`sample: ${errorMessage(e)}`);
    return 1;
  });
