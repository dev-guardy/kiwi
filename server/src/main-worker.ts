import { trimLog } from './agents/activity.ts';
import { ensureCast } from './agents/cast.ts';
import { ensureSeats } from './agents/roster.ts';
import { ensureAgents } from './agents/store.ts';
import { patrolMinutes, schedulePatrol } from './compile/patrol.ts';
import { config } from './config.ts';
import { guardProcess, migrate, sql, untilDatabase } from './db.ts';
import { Inbox } from './ingest/watch.ts';
import { followModels } from './llm/chosen.ts';
import { seed } from './seed.ts';
import { tellSettled } from './spaces/news.ts';
import { buildWorker } from './tasks/handlers.ts';
import { TRIM_EVERY_MS, trimTasks } from './tasks/retention.ts';
import { log } from './util/log.ts';
import { queueDueRuns } from './web/intake.ts';
import { followZone } from './zone.ts';

guardProcess('worker');
const { collectionId, seats } = await untilDatabase('start', async () => {
  await migrate();
  const { collectionId } = await seed();
  await followModels();
  await followZone();
  const seats = await ensureSeats();
  // The agent work is done as when no other is named: made once, from the general example (agents/store.ts).
  await ensureAgents();
  // The cast an install starts with: wiki editors, bloggers and members of the community, made once (agents/cast.ts).
  await ensureCast();
  // The first round soon after start, so work stranded by a restart is picked up.
  await schedulePatrol(60_000);
  return { collectionId, seats };
});
const worker = buildWorker(undefined, undefined, { patrol: true, seats: true });
const inbox = config.watchDir ? new Inbox(config.watchDir, collectionId) : undefined;
log.info('worker started', {
  agents: seats,
  patrol_minutes: await patrolMinutes().catch(() => null),
  watch_dir: config.watchDir ?? null,
});
const trim = setInterval(() => void trimLog(), 10 * 60_000);
trim.unref();
// Finished tasks past keeping, once soon after start and then by the hour (tasks/retention.ts).
setTimeout(() => void trimTasks(), 60_000).unref();
setInterval(() => void trimTasks(), TRIM_EVERY_MS).unref();
// Web sources whose re-check is due (web/intake.ts); none is checked on a schedule before a person ran it once.
setInterval(() => void queueDueRuns().catch(() => {}), 60_000).unref();
// Files put into spaces that can be used now: whoever put them there is told (spaces/news.ts).
setInterval(() => void tellSettled().catch(() => {}), 10_000).unref();
const stop = () => {
  worker.stop(config.worker.stopGraceSeconds * 1000);
  inbox?.stop();
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
await Promise.all([worker.run(), inbox?.run()]);
// Tasks handed back are another worker's now: their handlers here end with the process, unfinished.
if (worker.handedBack > 0) process.exit(0);
await sql.end();
