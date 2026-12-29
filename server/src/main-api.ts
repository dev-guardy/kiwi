import { serve } from '@hono/node-server';
import { ensureSeats } from './agents/roster.ts';
import { ensureAgents } from './agents/store.ts';
import { app } from './api/app.ts';
import { config } from './config.ts';
import { guardProcess, limitStatements, migrate, sql, untilDatabase } from './db.ts';
import { followModels } from './llm/chosen.ts';
import { flushVisits, startUpkeep } from './popularity.ts';
import { seed } from './seed.ts';
import { flushUsage } from './usage.ts';
import { log } from './util/log.ts';
import { followZone } from './zone.ts';

guardProcess('api');
limitStatements(config.databaseStatementMs);
await untilDatabase('start', async () => {
  await migrate();
  await seed();
  await followModels();
  await followZone();
  await ensureSeats();
  // The agent work is done as when no other is named: made once, from the general example (agents/store.ts).
  await ensureAgents();
});
startUpkeep();
const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) =>
  log.info('api listening', { url: `http://${config.host}:${info.port}` }),
);

const stop = () => {
  server.close(
    () =>
      void Promise.all([flushUsage(), flushVisits()])
        .then(() => sql.end())
        .then(() => process.exit(0)),
  );
  setTimeout(() => process.exit(0), 5000).unref();
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
