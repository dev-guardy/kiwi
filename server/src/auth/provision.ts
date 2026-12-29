/**
 * Collections and people made at the console (`cli ingest --collection`, `cli user add`): what the
 * administrator's pages do with a form, for a script that sets an installation up (a benchmark over
 * public datasets, a restore drill, a demo). A change to who may read what is recorded as it is from
 * the pages, under the name "cli".
 */
import { randomBytes } from 'node:crypto';
import { audienceName } from '../api/admin.ts';
import { sql } from '../db.ts';
import { randomId } from '../util/ids.ts';
import { ensureAudience, type Viewer } from './acl.ts';
import { recordAccessChange } from './audit.ts';
import { createUser } from './session.ts';

/** Whoever runs the command line on the server: no account, and already able to read the database itself. */
const CONSOLE: Viewer = {
  userId: '',
  login: 'cli',
  name: 'cli',
  isAdmin: true,
  clearance: 0,
  principals: [],
  audiences: [],
};

/** Readers as given on the command line: `all`, `members`, or logins. A login nobody has is refused: a list that names no one would be read by no one. */
export async function principalsOf(readers: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const r of readers.map((x) => x.trim()).filter(Boolean)) {
    if (r === 'all' || r === 'members') {
      out.push(r);
      continue;
    }
    const [u] = await sql<{ id: string }[]>`select id from users where login = ${r} and not disabled`;
    if (!u) throw new Error(`no user "${r}" (add one with: cli user add ${r})`);
    out.push(`user:${u.id}`);
  }
  if (out.length === 0) throw new Error('a collection needs at least one reader: all, members, or logins');
  return [...new Set(out)].sort();
}

/**
 * The collection of this name, made if there is none: readable by everyone unless readers are named. One that
 * exists is used as it is; naming other readers for it than it has is refused, since changing who reads a
 * collection changes who reads every page written from it and is done where that is shown (Admin → Collections).
 */
export async function collectionNamed(name: string, readers?: string[]): Promise<{ id: string; created: boolean }> {
  const wanted = readers ? await principalsOf(readers) : undefined;
  const [have] = await sql<{ id: string; principals: string[] }[]>`
    select c.id, a.principals from collections c join audiences a on a.id = c.audience_id where c.kind = 'shared' and lower(c.name) = lower(${name})`;
  if (have) {
    if (wanted && wanted.join('\n') !== [...new Set(have.principals)].sort().join('\n'))
      throw new Error(`the collection "${name}" exists with other readers; change them in Admin → Collections`);
    return { id: have.id, created: false };
  }
  const principals = wanted ?? ['all'];
  const id = randomId('col');
  await sql.begin(async (tx) => {
    const audienceId = await ensureAudience(principals, audienceName(principals, name), tx);
    await tx`insert into collections (id, name, description, audience_id, level) values (${id}, ${name}, '', ${audienceId}, 0)`;
    await recordAccessChange(tx, CONSOLE, {
      action: 'collection.created',
      subject: { type: 'collection', id, name },
      own: false,
      after: { name, principals, level: 0 },
    });
  });
  return { id, created: true };
}

/** A person who signs in with a password, which is made here and shown once. A login that exists is left as it is. */
export async function addUser(login: string, name = login): Promise<{ id: string; password?: string }> {
  if (!/^[a-z0-9][a-z0-9._-]{1,39}$/i.test(login))
    throw new Error('a login is 2 to 40 letters, digits, dots, dashes or underscores');
  const [have] = await sql<{ id: string }[]>`select id from users where login = ${login}`;
  if (have) return { id: have.id };
  const password = randomBytes(15).toString('base64url');
  return { id: await createUser({ login, name, password }), password };
}
