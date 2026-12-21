import { ALL_AUDIENCE_ID, ensureAudience } from './auth/acl.ts';
import { createUser } from './auth/session.ts';
import { sql } from './db.ts';
import { defaultLocale, LOCALES, translator } from './i18n/index.ts';
import { randomId } from './util/ids.ts';

const DEV_ADMIN_PASSWORD = 'kiwi-admin';
/** The first administrator's password, at the least, on a production server. */
const FIRST_ADMIN_PASSWORD_MIN = 12;

/** Minimum data for a working instance: the everyone-audience, a pool, an admin. */
export async function seed(): Promise<{ collectionId: string }> {
  // What is created here is named once, in the deployment's language. Nothing that exists is renamed:
  // the shared collection is known by the name it was given, whichever language gave it.
  const t = translator(defaultLocale());
  const shared = LOCALES.map((locale) => translator(locale)('seed.collection'));
  await ensureAudience(['all'], t('audience.all'));
  // Several processes may start on an empty database at once; each step holds whichever of them comes second.
  await sql`insert into collections (id, name, description, audience_id, level)
            select ${randomId('col')}, ${t('seed.collection')}, ${t('seed.collectionAbout')}, ${ALL_AUDIENCE_ID}, 0
            where not exists (select 1 from collections where name = any(${shared}))`.catch(() => {});
  const [col] = await sql<
    { id: string }[]
  >`select id from collections where name = any(${shared}) order by created_at limit 1`;
  const collectionId = col!.id;
  const [admin] = await sql<{ id: string }[]>`select id from users where login = 'admin'`;
  if (!admin) {
    // An empty value (a copied .env.example) is no password at all. A development checkout gets a
    // known one; a production build (the image sets NODE_ENV) never creates an administrator
    // whose password is printed in the README.
    const given = process.env.KIWI_ADMIN_PASSWORD?.trim();
    if (!given && process.env.NODE_ENV === 'production') {
      throw new Error(
        'KIWI_ADMIN_PASSWORD is not set. It is the password of the administrator created on the first start; set it and start again.',
      );
    }
    // The administrator of a server others reach signs in with it until someone changes it: not a word to guess.
    if (given && given.length < FIRST_ADMIN_PASSWORD_MIN && process.env.NODE_ENV === 'production') {
      throw new Error(
        `KIWI_ADMIN_PASSWORD is shorter than ${FIRST_ADMIN_PASSWORD_MIN} characters. Set a longer one and start again.`,
      );
    }
    const password = given || DEV_ADMIN_PASSWORD;
    await createUser({ login: 'admin', name: t('seed.admin'), password, isAdmin: true, clearance: 9 }).catch(
      async (e: unknown) => {
        const [now] = await sql`select 1 from users where login = 'admin'`;
        if (!now) throw e;
      },
    );
  }
  return { collectionId };
}
