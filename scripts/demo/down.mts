/**
 * `pnpm demo:down`: removes the demo's database, search indices and data directory.
 * The development database, index and data are not touched.
 */
import { DEMO } from './lib/env.mts';
import { removeDemo } from './lib/reset.mts';

await removeDemo();
console.log(`removed database ${DEMO.database}, indices ${DEMO.indexPrefix}_*, and ${DEMO.dataDir}`);
