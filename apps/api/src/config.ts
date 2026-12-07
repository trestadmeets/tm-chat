import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  APP_ENCRYPTION_KEY: z.string().refine((v) => Buffer.from(v, 'base64').length === 32, 'APP_ENCRYPTION_KEY måste vara 32 byte i base64'),
  PUBLIC_ORIGIN: z.string().url(),
  API_PORT: z.coerce.number().int().default(4000),
  API_HOST: z.string().default('127.0.0.1'),
  TRUST_PROXY: z.enum(['true', 'false']).default('false'),
  // Matrix (krypterad chatt). Saknas MATRIX_INTERNAL_URL är chatten avstängd.
  MATRIX_INTERNAL_URL: z.string().url().optional(),
  MATRIX_SERVER_NAME: z.string().min(1).optional(),
  MATRIX_PUBLIC_BASEURL: z.string().url().optional(),
  MATRIX_BOT_LOCALPART: z.string().regex(/^[a-z0-9._=-]+$/).default('trestad'),
  MATRIX_JWT_SECRET: z.string().min(32).optional(),
  MATRIX_AS_TOKEN: z.string().min(32).optional(),
  // ENDAST FÖR LOKAL TESTNING: snabbinloggning som valfritt testkonto, utan lösenord och tvåsteg.
  // Fungerar bara med NODE_ENV=development och vägrar starta med en https-adress (dvs. en riktig server).
  DEV_SNABBINLOGGNING: z.enum(['på', 'av']).default('av'),
  // Vem som helst kan skapa ett konto utan inbjudan. Kontot ser ingenting förrän en administratör
  // har verifierat personen fysiskt. Sätt till av för att bara tillåta inbjudningar.
  OPPEN_REGISTRERING: z.enum(['på', 'av']).default('på'),
  /** Anrop per minut och IP-adress. I utvecklingsmiljön delar alla testwebbläsare samma adress. */
  // Pushnotiser (Web Push). Skapa nycklarna med: pnpm --filter @tm/api vapid. Utan dem är push avstängt.
  VAPID_PUBLIC_KEY: z.string().regex(/^[A-Za-z0-9_-]{80,100}$/).optional(),
  VAPID_PRIVATE_KEY: z.string().regex(/^[A-Za-z0-9_-]{40,50}$/).optional(),
  /** Kontaktadress till den som driver servern, för pushtjänsterna (mailto: eller https:). Standard: PUBLIC_ORIGIN. */
  VAPID_SUBJECT: z.string().regex(/^(mailto:|https:\/\/)/).optional(),
  // Synapse skickar chattens händelser hit (appservice), så att API:t kan skicka notiser om nya meddelanden.
  MATRIX_HS_TOKEN: z.string().min(32).optional(),
  ANROP_PER_MINUT: z.coerce.number().int().min(10).max(100000).default(300),
});

export type Config = z.infer<typeof schema> & { isProd: boolean; cookieName: string; secureCookies: boolean };

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Felaktig konfiguration:\n${msg}`);
  }
  const c = parsed.data;
  const matrixKeys = ['MATRIX_INTERNAL_URL', 'MATRIX_SERVER_NAME', 'MATRIX_PUBLIC_BASEURL', 'MATRIX_JWT_SECRET', 'MATRIX_AS_TOKEN'] as const;
  const setKeys = matrixKeys.filter((k) => c[k]);
  if (setKeys.length > 0 && setKeys.length < matrixKeys.length) {
    throw new Error(`Felaktig konfiguration: Matrix kräver alla av ${matrixKeys.join(', ')}`);
  }
  const secure = c.PUBLIC_ORIGIN.startsWith('https://');
  if (c.NODE_ENV === 'production' && !secure) throw new Error('PUBLIC_ORIGIN måste använda https i produktion');
  if (c.DEV_SNABBINLOGGNING === 'på' && (c.NODE_ENV !== 'development' || secure)) {
    throw new Error('DEV_SNABBINLOGGNING får bara slås på i lokal utveckling (NODE_ENV=development och en http-adress).');
  }
  return {
    ...c,
    isProd: c.NODE_ENV === 'production',
    secureCookies: secure,
    // __Host- kräver Secure och fungerar därför bara över https
    cookieName: secure ? '__Host-tm_session' : 'tm_session',
  };
}
