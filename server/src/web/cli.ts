/**
 * `cli web …`: web sources from the command line (docs/WEB-INTAKE.md).
 *
 *   web list [--collection <id|name>]
 *   web add --collection <id|name> --name <name> --origin <https://host> [--origin …] [--prefix /path/ …]
 *           --start <url> [--start …] [--mode pages|follow] [--depth n] [--max-pages n] [--max-mb n]
 *           [--per-minute n] [--recheck hours] [--off]
 *   web run <wsrc_…> [--dry-run]     queue a run for the worker; --dry-run fetches no page and stores nothing
 *   web retry <wsrc_…>               fetch again what failed
 *   web check <url>                  which web sources allow an address, and whether a run would fetch it
 *
 * The command line never fetches a page itself: runs are the worker's, under the same
 * politeness as every other fetch.
 */
import { sql } from '../db.ts';
import { loadSource } from './intake.ts';
import {
  checkRules,
  createSource,
  listSources,
  type Preview,
  preview,
  queueRun,
  retryFailed,
  sourcesAllowing,
} from './sources.ts';

const USAGE =
  'usage: cli web <list [--collection id|name] | add --collection id|name --name n --origin url [--prefix /p/] --start url [--mode pages|follow] [--depth n] [--max-pages n] [--max-mb n] [--per-minute n] [--recheck hours] [--off] | run wsrc_… [--dry-run] | retry wsrc_… | check url>';

function many(args: string[], name: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) if (args[i] === name && args[i + 1] !== undefined) out.push(args[++i]!);
  return out;
}
const one = (args: string[], name: string) => many(args, name)[0];

async function collectionId(ref: string | undefined): Promise<string | undefined> {
  if (!ref) return undefined;
  const [c] = await sql<
    { id: string }[]
  >`select id from collections where kind = 'shared' and (id = ${ref} or lower(name) = lower(${ref})) order by id = ${ref} desc limit 1`;
  return c?.id;
}

function printPreview(p: Preview): void {
  for (const r of p.robots)
    console.log(`robots.txt ${r.origin}: ${r.state}${r.kept ? ' (kept copy)' : ' (fetched now, not kept)'}`);
  for (const i of p.items)
    console.log(
      `${i.outcome.padEnd(7)}  ${i.canonical ?? i.url}${i.reason ? `  (${i.reason}${i.address ? ` ${i.address}` : ''})` : ''}`,
    );
  if (p.follow)
    console.log(
      `then: links inside the allow-list, up to depth ${p.follow.max_depth}, at most ${p.follow.max_pages} pages`,
    );
}

export async function webCommand(args: string[]): Promise<number> {
  const [found] = await sql<{ ready: boolean }[]>`select to_regclass('public.web_sources') is not null as ready`;
  if (!found?.ready) {
    console.error('web_sources does not exist yet: migration 033 is applied when the API or the worker starts');
    return 1;
  }
  const [sub, ...rest] = args;
  switch (sub) {
    case 'list': {
      const ref = one(rest, '--collection');
      const ids = ref
        ? [await collectionId(ref)].filter((x): x is string => !!x)
        : (await sql<{ id: string }[]>`select distinct collection_id as id from web_sources`).map((r) => r.id);
      if (ref && !ids.length) {
        console.error(`no such collection: ${ref}`);
        return 1;
      }
      let n = 0;
      for (const id of ids) {
        for (const s of await listSources(id)) {
          n++;
          const states =
            Object.entries(s.states)
              .map(([k, v]) => `${k} ${v}`)
              .join(', ') || 'no pages yet';
          console.log(`${s.id}  ${s.enabled ? 'on ' : 'off'}  ${s.mode.padEnd(6)}  ${s.name}  [${s.collection_id}]`);
          console.log(
            `    allow ${s.origins.join(' ')}  paths ${s.path_prefixes.join(' ')}  ${s.per_minute}/min  ${s.recheck_hours ? `every ${s.recheck_hours} h` : 'no re-check'}`,
          );
          console.log(
            `    pages ${s.pages}/${s.max_pages}: ${states}${s.last_run ? `; last run ${s.last_run.at}: ${s.last_run.checked} checked, ${s.last_run.waiting} waiting` : '; never run'}`,
          );
          for (const r of s.last_run?.reasons ?? []) console.log(`      ${r.state} ${r.reason}: ${r.n}`);
        }
      }
      if (!n) console.log('no web sources: nothing is fetched from the web');
      return 0;
    }
    case 'add': {
      const col = await collectionId(one(rest, '--collection'));
      if (!col) {
        console.error('give an existing collection: --collection <id|name>');
        return 1;
      }
      const input: Record<string, unknown> = {
        name: one(rest, '--name'),
        origins: many(rest, '--origin'),
        start_urls: many(rest, '--start'),
        ...(many(rest, '--prefix').length ? { path_prefixes: many(rest, '--prefix') } : {}),
        ...(one(rest, '--mode') ? { mode: one(rest, '--mode') } : {}),
        ...(one(rest, '--depth') ? { max_depth: one(rest, '--depth') } : {}),
        ...(one(rest, '--max-pages') ? { max_pages: one(rest, '--max-pages') } : {}),
        ...(one(rest, '--max-mb') ? { max_mb: one(rest, '--max-mb') } : {}),
        ...(one(rest, '--per-minute') ? { per_minute: one(rest, '--per-minute') } : {}),
        ...(one(rest, '--recheck') ? { recheck_hours: one(rest, '--recheck') } : {}),
        enabled: !rest.includes('--off'),
      };
      const checked = checkRules(input);
      if (!checked.ok) {
        for (const p of checked.problems)
          console.error(
            `${p.field}: ${p.why}${'value' in p && p.value ? ` (${p.value})` : ''}${p.why === 'range' ? ` (${p.min}–${p.max})` : ''}`,
          );
        return 1;
      }
      const id = await createSource(col, checked.rules, null);
      console.log(`${id} added; nothing is fetched until it is run: cli web run ${id} [--dry-run]`);
      return 0;
    }
    case 'run':
    case 'retry': {
      const s = rest[0] ? await loadSource(rest[0]) : undefined;
      if (!s) {
        console.error(`no such web source: ${rest[0] ?? ''}\n${USAGE}`);
        return 1;
      }
      if (sub === 'run' && rest.includes('--dry-run')) {
        printPreview(await preview(s));
        console.log('dry run: no page fetched, nothing stored');
        return 0;
      }
      if (!s.enabled) {
        console.error('the web source is turned off');
        return 1;
      }
      if (sub === 'run') {
        await queueRun(s.id);
        console.log('run queued; the worker fetches the pages');
      } else console.log(`queued ${await retryFailed(s.id)} page(s) to be fetched again; the worker fetches them`);
      return 0;
    }
    case 'check': {
      const url = rest[0];
      if (!url) {
        console.error(USAGE);
        return 1;
      }
      const allowing = await sourcesAllowing(url);
      if (!allowing.length) {
        console.log('no web source allows this address: it would not be fetched');
        return 0;
      }
      for (const a of allowing) {
        const s = (await loadSource(a.id))!;
        console.log(`${a.id}  ${a.name}  [${a.collection_id}]${s.enabled ? '' : '  (off)'}`);
        printPreview(await preview({ ...s, start_urls: [] }, [url]));
      }
      return 0;
    }
    default:
      console.error(USAGE);
      return 1;
  }
}
