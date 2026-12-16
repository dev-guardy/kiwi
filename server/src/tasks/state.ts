/**
 * Where a recurring job left off. A job that must not start from the beginning every time
 * (the patrol's link upkeep, its walk through pages of an older recipe, the clearing of
 * finished tasks) keeps one row here; `settings` is for what an administrator chooses.
 */
import { sql, type Tx } from '../db.ts';

export async function readState<T>(name: string, tx: Tx | typeof sql = sql): Promise<T | undefined> {
  const [row] = await tx<{ state: T }[]>`select state from job_state where name = ${name}`;
  return row?.state;
}

export async function writeState(name: string, state: unknown, tx: Tx | typeof sql = sql): Promise<void> {
  await tx`
    insert into job_state (name, state) values (${name}, ${sql.json(state as never)})
    on conflict (name) do update set state = excluded.state, updated_at = now()`;
}
