/** Testmiljö. Kan överskridas med miljövariabler i CI. */
export const TEST_ENV = {
  adminUrl: process.env.TEST_DATABASE_ADMIN_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/postgres',
  appUser: 'trestad_app',
  appPassword: 'test-app',
  migratorUser: 'trestad_migrator',
  migratorPassword: 'test-migrator',
  host: process.env.TEST_DATABASE_HOST ?? '127.0.0.1:5432',
  template: 'tm_test_template',
  redisUrl: process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6379/15',
};
export const dbUrl = (user: string, pass: string, db: string) => `postgres://${user}:${pass}@${TEST_ENV.host}/${db}`;

/**
 * Riktig Synapse för chatt-testerna. Testerna hoppas över om den inte är konfigurerad.
 * Lokalt: TEST_MATRIX_URL=http://127.0.0.1:8008 plus samma hemligheter som i .env.
 */
export const MATRIX_TEST_ENV = process.env.TEST_MATRIX_URL
  ? {
      MATRIX_INTERNAL_URL: process.env.TEST_MATRIX_URL,
      MATRIX_SERVER_NAME: process.env.TEST_MATRIX_SERVER_NAME ?? 'localhost',
      MATRIX_PUBLIC_BASEURL: process.env.TEST_MATRIX_URL,
      MATRIX_JWT_SECRET: process.env.TEST_MATRIX_JWT_SECRET ?? '',
      MATRIX_AS_TOKEN: process.env.TEST_MATRIX_AS_TOKEN ?? '',
    }
  : null;
