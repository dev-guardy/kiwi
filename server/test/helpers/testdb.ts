/**
 * A throwaway PostgreSQL database for tests that need one.
 *
 * Tests never run against a database somebody uses. Each test file that needs storage
 * makes its own database on the development server (kiwi_test_<random>), points
 * DATABASE_URL at it before the code under test is imported (the configuration is read
 * at import), and drops it when done. When no server answers, `createTestDatabase`
 * returns undefined and the tests that need it are skipped with a message.
 */
import { randomBytes } from 'node:crypto';
import postgres from 'postgres';

/** A server to make the database on: any database of a role that may create databases. */
const ADMIN_URL = process.env.TEST_DATABASE_SERVER_URL ?? 'postgres://kiwi:kiwi@127.0.0.1:54329/postgres';

export interface TestDatabase {
  name: string;
  url: string;
  /** Drop the database. Close the code's own connections first. */
  drop: () => Promise<void>;
}

export async function createTestDatabase(): Promise<TestDatabase | undefined> {
  const name = `kiwi_test_${randomBytes(6).toString('hex')}`;
  const admin = postgres(ADMIN_URL, { max: 1, connect_timeout: 3, onnotice: () => {} });
  try {
    await admin.unsafe(`create database ${name}`);
  } catch (e) {
    await admin.end({ timeout: 1 }).catch(() => {});
    // Written straight to the terminal: a test runner hides console output of tests that did not fail.
    process.stderr.write(
      `[skip] tests that need a database were skipped: no PostgreSQL to test against at ${new URL(ADMIN_URL).host} (${e instanceof Error ? e.message : String(e)}). Start the development stack (docker compose -f compose.dev.yaml up -d) or set TEST_DATABASE_SERVER_URL.\n`,
    );
    return undefined;
  }
  await admin.end({ timeout: 1 });
  const url = new URL(ADMIN_URL);
  url.pathname = `/${name}`;
  return {
    name,
    url: url.toString(),
    drop: async () => {
      const again = postgres(ADMIN_URL, { max: 1, connect_timeout: 3, onnotice: () => {} });
      try {
        await again.unsafe(`drop database if exists ${name} with (force)`);
      } finally {
        await again.end({ timeout: 1 }).catch(() => {});
      }
    },
  };
}

/** Where DATABASE_URL points when there is no server: nowhere, so that nothing can reach a real database by default. */
export const NO_DATABASE_URL = 'postgres://127.0.0.1:1/kiwi_test_none';

/**
 * Refuse to go on unless the code under test is connected to a throwaway database. The
 * configuration is read when modules load; a module imported before DATABASE_URL was set
 * would be talking to the default (development) database, and this is what notices.
 */
export async function assertThrowaway(sql: (strings: TemplateStringsArray) => PromiseLike<unknown>): Promise<void> {
  const rows = (await sql`select current_database() as name`) as Array<{ name: string }>;
  const name = rows[0]?.name ?? '';
  if (!/^kiwi_test_[0-9a-f]{12}$/.test(name)) throw new Error(`tests must run in a throwaway database, not "${name}"`);
}
