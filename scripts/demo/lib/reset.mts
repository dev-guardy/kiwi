/**
 * Removing the demo: its database, its search indices and its data directory. Only the
 * demo's own names are ever touched (lib/env.mts refuses the development ones).
 */
import { rm } from 'node:fs/promises';
import { assertNotDevelopment, DEMO, postgres } from './env.mts';

export async function removeDemo(): Promise<void> {
  assertNotDevelopment();
  const sql = postgres();
  try {
    await sql.unsafe(`drop database if exists "${DEMO.database.replace(/"/g, '')}" with (force)`);
  } finally {
    await sql.end();
  }
  // The indices are named <prefix>_pages_v1 and so on; their aliases go with them.
  const res = await fetch(`${DEMO.opensearch}/_cat/indices/${DEMO.indexPrefix}_*?format=json`).catch(() => undefined);
  if (res?.ok) {
    for (const i of (await res.json()) as Array<{ index: string }>) {
      if (!i.index.startsWith(`${DEMO.indexPrefix}_`)) continue;
      await fetch(`${DEMO.opensearch}/${i.index}`, { method: 'DELETE' });
    }
  }
  await rm(DEMO.dataDir, { recursive: true, force: true });
}

export async function databaseExists(): Promise<boolean> {
  const sql = postgres();
  try {
    const rows = await sql.unsafe(`select 1 from pg_database where datname = '${DEMO.database.replace(/'/g, '')}'`);
    return rows.length > 0;
  } finally {
    await sql.end();
  }
}

export async function createDatabase(): Promise<void> {
  assertNotDevelopment();
  const sql = postgres();
  try {
    await sql.unsafe(`create database "${DEMO.database.replace(/"/g, '')}"`);
  } finally {
    await sql.end();
  }
}
