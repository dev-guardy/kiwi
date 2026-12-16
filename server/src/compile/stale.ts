/**
 * Marking a document's coverage as out of date (compile/coverage.ts) where no trigger sees the change: a plan
 * made or taken back. Kept apart so that the planner can say so without depending on what measures. Each mark
 * adds one to `marks`, so that a measure begun before it does not clear it (migrations/042_coverage.sql).
 */
import { sql } from '../db.ts';

export async function markCoverageStale(documentIds: string[]): Promise<void> {
  const ids = [...new Set(documentIds)].filter(Boolean);
  if (ids.length === 0) return;
  await sql`
    insert into document_coverage (document_id) select id from documents where id = any(${ids}) order by id
    on conflict (document_id) do update set stale = true, marks = document_coverage.marks + 1`;
}
