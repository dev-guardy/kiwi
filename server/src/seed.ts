import { ALL_AUDIENCE_ID, ensureAudience } from './auth/acl.ts';
import { FIRST_ADMIN_PASSWORD_MIN, wantsFirstAdmin } from './auth/first-admin.ts';
import { createUser } from './auth/session.ts';
import { sql } from './db.ts';
import { defaultLocale, LOCALES, translator } from './i18n/index.ts';
import { randomId } from './util/ids.ts';
import { log } from './util/log.ts';

const DEV_ADMIN_PASSWORD = 'kiwi-admin';

/** Minimum data for a working instance: the everyone-audience, a pool, an admin where one is named. */
export async function seed(): Promise<{ collectionId: string }> {
  // What is created here is named once, in the deployment's language. Nothing that exists is renamed:
  // the shared collection is known by the name it was given, whichever language gave it.
  const t = translator(defaultLocale());
  const shared = LOCALES.map((locale) => translator(locale)('seed.collection'));
  await ensureAudience(['all'], t('audience.all'));
  // Several processes may start on an empty database at once; each step holds whichever of them comes second.
  await sql`insert into collections (id, name, description, audience_id, level)
            select ${randomId('col')}, ${t('seed.collection')}, ${t('seed.collectionAbout')}, ${ALL_AUDIENCE_ID}, 0
            where not exists (select 1 from collections where kind = 'shared' and name = any(${shared}))`.catch(
    () => {},
  );
  const [col] = await sql<
    { id: string }[]
  >`select id from collections where kind = 'shared' and name = any(${shared}) order by created_at limit 1`;
  const collectionId = col!.id;
  if (await wantsFirstAdmin()) {
    // An empty value (a copied .env.example) is no password at all. A development checkout gets a known one; a
    // production build (the image sets NODE_ENV) never has an administrator whose password is printed in the README:
    // it asks whoever opens it first to make their own (auth/first-admin.ts).
    const production = process.env.NODE_ENV === 'production';
    const password = process.env.KIWI_ADMIN_PASSWORD?.trim() || (production ? '' : DEV_ADMIN_PASSWORD);
    if (production && password && password.length < FIRST_ADMIN_PASSWORD_MIN)
      throw new Error(
        `KIWI_ADMIN_PASSWORD is shorter than ${FIRST_ADMIN_PASSWORD_MIN} characters. Set a longer one and start again.`,
      );
    if (password)
      await createUser({ login: 'admin', name: t('seed.admin'), password, isAdmin: true, clearance: 9 }).catch(
        async (e: unknown) => {
          const [now] = await sql`select 1 from users where login = 'admin'`;
          if (!now) throw e;
        },
      );
    else log.info('no administrator yet: open the site to make the first one');
  }
  return { collectionId };
}
