/**
 * Skapar databas och databasroller för utveckling/testning.
 * I produktion görs detta en gång av driftansvarig (se docs/installation.md).
 */
import postgres from 'postgres';

export async function setupDatabase(opts: { adminUrl: string; appUrl: string; migratorUrl: string; reset?: boolean }) {
  const app = new URL(opts.appUrl);
  const mig = new URL(opts.migratorUrl);
  const dbName = mig.pathname.slice(1);
  const ident = /^[a-z_][a-z0-9_]*$/;
  for (const n of [dbName, app.username, mig.username]) if (!ident.test(n)) throw new Error(`Ogiltigt namn: ${n}`);

  const admin = postgres(opts.adminUrl, { max: 1, onnotice: () => {} });
  try {
    if (opts.reset) await admin.unsafe(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    for (const [user, pass] of [[mig.username, decodeURIComponent(mig.password)], [app.username, decodeURIComponent(app.password)]] as const) {
      const exists = await admin`SELECT 1 FROM pg_roles WHERE rolname = ${user}`;
      const verb = exists.length ? 'ALTER' : 'CREATE';
      // Lösenord kan inte parametriseras i CREATE ROLE; citeras säkert via format(%L).
      const { stmt } = (await admin<{ stmt: string }[]>`SELECT format(${`${verb} ROLE ${user} LOGIN PASSWORD %L`}, ${pass}::text) AS stmt`)[0]!;
      await admin.unsafe(stmt);
    }
    const db = await admin`SELECT 1 FROM pg_database WHERE datname = ${dbName}`;
    if (!db.length) await admin.unsafe(`CREATE DATABASE ${dbName} OWNER ${mig.username}`);
    await admin.unsafe(`REVOKE ALL ON DATABASE ${dbName} FROM PUBLIC`);
    await admin.unsafe(`GRANT CONNECT ON DATABASE ${dbName} TO ${app.username}`);
  } finally {
    await admin.end();
  }
  // Ägaren låser public-schemat så att app-rollen inte kan skapa objekt.
  const owner = postgres(opts.migratorUrl, { max: 1, onnotice: () => {} });
  try {
    await owner.unsafe(`REVOKE CREATE ON SCHEMA public FROM PUBLIC`).catch(() => {});
  } finally {
    await owner.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { DATABASE_ADMIN_URL, DATABASE_URL, DATABASE_MIGRATOR_URL } = process.env;
  if (!DATABASE_ADMIN_URL || !DATABASE_URL || !DATABASE_MIGRATOR_URL) {
    console.error('DATABASE_ADMIN_URL, DATABASE_URL och DATABASE_MIGRATOR_URL måste vara satta');
    process.exit(1);
  }
  if (process.env.NODE_ENV === 'production') {
    console.error('setup är endast avsett för utveckling. Se docs/installation.md för produktion.');
    process.exit(1);
  }
  const reset = process.argv.includes('--reset');
  await setupDatabase({ adminUrl: DATABASE_ADMIN_URL, appUrl: DATABASE_URL, migratorUrl: DATABASE_MIGRATOR_URL, reset });
  console.log(reset ? 'Databasen är nollställd och rollerna klara.' : 'Databas och roller klara.');
}
