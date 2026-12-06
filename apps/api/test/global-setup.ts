import { migrate, setupDatabase } from '@tm/db';
import { TEST_ENV, dbUrl } from './env';

/** Skapar en migrerad malldatabas en gång; varje testfil kopierar den till en egen databas. */
export default async function globalSetup() {
  const t = TEST_ENV;
  await setupDatabase({
    adminUrl: t.adminUrl,
    appUrl: dbUrl(t.appUser, t.appPassword, t.template),
    migratorUrl: dbUrl(t.migratorUser, t.migratorPassword, t.template),
    reset: true,
  });
  await migrate(dbUrl(t.migratorUser, t.migratorPassword, t.template), () => {});
}
