/**
 * The seats agents work at.
 *
 * Seats are rows, so every process sees the same ones. A worker process sits down at
 * enabled seats nobody holds, says so regularly, and gets up when it stops or when
 * the seat is switched off. A seat whose holder has gone quiet is free again.
 */
import { config } from '../config.ts';
import { sql } from '../db.ts';
import { defaultLocale, LOCALES, type Locale, translator } from '../i18n/index.ts';
import { providers } from '../llm/client.ts';
import { forgetSetting, getSetting, setSetting } from '../settings.ts';

/** A holder that has not been heard from for this long has left its seat. */
export const SEAT_STALE_SECONDS = 45;

/**
 * What a seat (a runner) is called until an administrator gives it a name, in the deployment's
 * language as the example agents are (agents/store.ts, presetWords). Not "Agent n": an agent is an
 * editor profile, and a runner only does work as one.
 */
export const defaultName = (seat: number, locale: Locale = defaultLocale()) =>
  translator(locale)('agents.runner.name', { n: seat });

/** What seats were called before, in every language: a seat still under one of these was never named. */
const formerNames = (seat: number): string[] => [`Agent ${seat}`, ...LOCALES.map((l) => defaultName(seat, l))];

/** The name a runner is shown by: one an administrator chose as it is; one it was never given in the reader's language. */
export const runnerName = (seat: number, name: string, locale: Locale): string =>
  formerNames(seat).includes(name) ? defaultName(seat, locale) : name;

/** A look is a handful of small numbers; the page picks sprite parts by them. Spread so neighbours differ. */
function lookOf(seat: number): { skin: number; hair: number; hairColor: number; top: number; extra: number } {
  return {
    skin: (seat * 3) % 5,
    hair: (seat * 5 + 1) % 7,
    hairColor: (seat * 2 + 3) % 6,
    top: (seat * 7 + 2) % 10,
    extra: (seat * 11) % 6,
  };
}

/**
 * Runners on a new installation where nobody said how many (`AGENTS`). A task spends nearly all its time waiting for the
 * writing model: a router to hosted models answers a dozen tasks as fast as one, a server of one's own what its GPU takes.
 */
const STARTING_RUNNERS = { hosted: 12, own: 6 };
const startingRunners = (): number =>
  config.agents.initial || (providers.chat === 'openrouter' ? STARTING_RUNNERS.hosted : STARTING_RUNNERS.own);

/** Make sure every seat exists and the configured number is enabled. Safe to call from every process at start. */
export async function ensureSeats(): Promise<number> {
  const max = Math.max(1, config.agents.max);
  const rows = Array.from({ length: max }, (_, i) => ({
    id: `agt_${String(i + 1).padStart(2, '0')}`,
    seat: i + 1,
    name: defaultName(i + 1),
    look: lookOf(i + 1),
  }));
  await sql`insert into agents ${sql(rows.map((r) => ({ ...r, look: sql.json(r.look as never) })))} on conflict (id) do nothing`;
  // A seat under a former default name takes today's; a name an administrator chose, or one another seat has, is left alone.
  for (const r of rows) {
    const former = formerNames(r.seat).filter((n) => n !== r.name);
    if (!former.length) continue;
    await sql`update agents set name = ${r.name} where id = ${r.id} and name = any(${former})
              and not exists (select 1 from agents o where lower(o.name) = lower(${r.name}) and o.id <> ${r.id})`;
  }
  const wanted = await getSetting<number | null>('agents.count', null);
  const count = Math.min(max, Math.max(1, wanted ?? startingRunners()));
  if (wanted === null)
    await sql`insert into settings (key, value) values ('agents.count', ${sql.json(count as never)}) on conflict (key) do nothing`;
  await sql`update agents set enabled = (seat <= ${count}) where enabled is distinct from (seat <= ${count})`;
  return count;
}

/**
 * After a writing model is connected in the console: an installation that started without one began with the runners
 * for a server of its own. Their number is made what this model takes, unless an administrator or `AGENTS` set it.
 */
export async function runnersForModel(): Promise<void> {
  const count = Math.min(config.agents.max, startingRunners());
  const [row] = await sql<{ value: number }[]>`
    update settings set value = ${sql.json(count as never)}, updated_at = now()
    where key = 'agents.count' and updated_by is null and value in (${sql.json(STARTING_RUNNERS.own as never)}, ${sql.json(STARTING_RUNNERS.hosted as never)})
      and value <> ${sql.json(count as never)}
    returning value`;
  if (!row) return;
  forgetSetting('agents.count');
  await sql`update agents set enabled = (seat <= ${count}) where enabled is distinct from (seat <= ${count})`;
  await sql`select pg_notify('agents', 'seats')`;
}

/** How many agents work at once. Takes effect within seconds: a seat switched off is left when its task ends. */
export async function setAgentCount(count: number, by: string | null): Promise<number> {
  const n = Math.min(config.agents.max, Math.max(1, Math.floor(count)));
  await setSetting('agents.count', n, by);
  await sql`update agents set enabled = (seat <= ${n}) where enabled is distinct from (seat <= ${n})`;
  await sql`select pg_notify('agents', 'seats')`;
  return n;
}

/** Sit down at up to `want` free seats. */
export async function takeSeats(worker: string, want: number): Promise<string[]> {
  if (want <= 0) return [];
  const rows = await sql<{ id: string }[]>`
    update agents set worker = ${worker}, beat = now(), state = 'idle', task_id = null, subject_type = null, subject_id = null, subject_title = null,
                      required_audiences = '{}', level = 0, progress_done = null, progress_total = null, since = now()
    where id in (
      select id from agents
      where enabled and (worker is null or beat is null or beat < now() - make_interval(secs => ${SEAT_STALE_SECONDS}))
      order by seat limit ${want} for update skip locked)
    returning id`;
  if (rows.length) await sql`select pg_notify('agents', 'seats')`;
  return rows.map((r) => r.id);
}

/**
 * How many seats this worker process should hold: the enabled seats divided among the processes
 * that are alive, rounded up. A process says it is alive here whether or not it holds a seat;
 * without that, the first to start would sit down everywhere and a second would find no chair.
 */
export async function fairShare(worker: string): Promise<number> {
  await sql`insert into worker_beats (worker) values (${worker}) on conflict (worker) do update set beat = now()`;
  const [row] = await sql<{ workers: number; seats: number }[]>`
    select (select count(*)::int from worker_beats where beat > now() - make_interval(secs => ${SEAT_STALE_SECONDS})) as workers,
           (select count(*)::int from agents where enabled) as seats`;
  return Math.ceil((row?.seats ?? 0) / Math.max(1, row?.workers ?? 1));
}

export async function workerGone(worker: string): Promise<void> {
  await sql`delete from worker_beats where worker = ${worker} or beat < now() - interval '1 day'`;
}

/** Say "still here", and learn which of my seats have been switched off. */
export async function keepSeats(worker: string, ids: string[]): Promise<{ lost: string[]; disabled: string[] }> {
  if (ids.length === 0) return { lost: [], disabled: [] };
  const rows = await sql<
    { id: string; enabled: boolean }[]
  >`update agents set beat = now() where worker = ${worker} and id = any(${ids}) returning id, enabled`;
  const mine = new Map(rows.map((r) => [r.id, r.enabled]));
  return { lost: ids.filter((id) => !mine.has(id)), disabled: ids.filter((id) => mine.get(id) === false) };
}

export async function leaveSeats(worker: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await sql`
    update agents set worker = null, beat = null, state = 'idle', task_id = null, subject_type = null, subject_id = null, subject_title = null,
                      required_audiences = '{}', level = 0, progress_done = null, progress_total = null, since = now()
    where worker = ${worker} and id = any(${ids})`;
  await sql`select pg_notify('agents', 'seats')`.catch(() => {});
}

/**
 * Give an agent the name an administrator chose. Names are how people tell agents apart, so
 * no two share one; the unique index on lower(name) is what settles two renames at once.
 */
export async function renameAgent(id: string, name: string, by: string): Promise<'ok' | 'taken' | 'missing'> {
  try {
    const rows = await sql`update agents set name = ${name}, named_by = ${by} where id = ${id} returning id`;
    if (rows.length === 0) return 'missing';
  } catch (e) {
    if ((e as { code?: string }).code === '23505') return 'taken';
    throw e;
  }
  await sql`select pg_notify('agents', 'seats')`;
  return 'ok';
}
