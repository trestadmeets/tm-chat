import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Testmiljö. Lokalt läses lösenorden för databasrollerna från .env, så att testerna
 * inte skriver över utvecklingsmiljöns lösenord. I CI sätts allt med miljövariabler.
 */
const envFile = fileURLToPath(new URL('../../../.env', import.meta.url));
const dotenv: Record<string, string> = existsSync(envFile)
  ? Object.fromEntries(readFileSync(envFile, 'utf8').split('\n')
      .map((l) => l.match(/^([A-Z0-9_]+)=(.*)$/)).filter((m): m is RegExpMatchArray => !!m).map((m) => [m[1]!, m[2]!]))
  : {};
const env = (k: string) => process.env[k] ?? dotenv[k];
const passwordOf = (url: string | undefined) => (url ? decodeURIComponent(new URL(url).password) : undefined);

export const TEST_ENV = {
  adminUrl: process.env.TEST_DATABASE_ADMIN_URL ?? env('DATABASE_ADMIN_URL') ?? 'postgres://postgres:postgres@127.0.0.1:5432/postgres',
  appUser: 'trestad_app',
  appPassword: passwordOf(env('DATABASE_URL')) ?? 'test-app',
  migratorUser: 'trestad_migrator',
  migratorPassword: passwordOf(env('DATABASE_MIGRATOR_URL')) ?? 'test-migrator',
  host: process.env.TEST_DATABASE_HOST ?? '127.0.0.1:5432',
  template: 'tm_test_template',
  redisUrl: process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6379/15',
};
export const dbUrl = (user: string, pass: string, db: string) => `postgres://${user}:${pass}@${TEST_ENV.host}/${db}`;

/**
 * Riktig Synapse för chatt-testerna: TEST_MATRIX_URL, annars Matrix-inställningarna i .env.
 * Testerna hoppas över om ingen Synapse är konfigurerad (sätt TEST_MATRIX=av för att hoppa över).
 */
const matrixUrl = process.env.TEST_MATRIX_URL ?? env('MATRIX_INTERNAL_URL');
export const MATRIX_TEST_ENV = matrixUrl && process.env.TEST_MATRIX !== 'av'
  ? {
      MATRIX_INTERNAL_URL: matrixUrl,
      MATRIX_SERVER_NAME: process.env.TEST_MATRIX_SERVER_NAME ?? env('MATRIX_SERVER_NAME') ?? 'localhost',
      MATRIX_PUBLIC_BASEURL: matrixUrl,
      MATRIX_JWT_SECRET: process.env.TEST_MATRIX_JWT_SECRET ?? env('MATRIX_JWT_SECRET') ?? '',
      MATRIX_AS_TOKEN: process.env.TEST_MATRIX_AS_TOKEN ?? env('MATRIX_AS_TOKEN') ?? '',
    }
  : null;
