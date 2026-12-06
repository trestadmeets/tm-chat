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
