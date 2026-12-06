# Installation och drift

## Lokal utveckling

**Krav:** Node 22, pnpm 10, PostgreSQL 16 och Redis 7 lokalt.

1. Installera beroenden:
   ```bash
   pnpm install
   ```
2. Kopiera `.env.example` till `.env`. Fyll i lösenord och skapa en krypteringsnyckel:
   ```bash
   openssl rand -base64 32
   ```
3. Skapa databas, databasroller och testkonton i ett steg:
   ```bash
   pnpm dev:reset
   ```
   Kommandot **raderar** utvecklingsdatabasen och skapar den på nytt. Testkontona är `admin` (superadmin), `erik`, `sara`, `ali`, `maja` och `johan`, alla med lösenordet `utveckling-1234`. Skriptet vägrar köra i produktion.
4. Starta API och webb:
   ```bash
   pnpm dev
   ```
   Öppna http://localhost:3000. Konton med rollen MODERATOR eller högre måste aktivera tvåstegsverifiering vid första inloggningen.

### Tester

```bash
pnpm --filter @tm/api test
```

Testerna körs mot en riktig PostgreSQL och Redis. Varje testfil får en egen, tillfällig databas. Testerna sätter om lösenorden för de lokala rollerna `trestad_app` och `trestad_migrator`, så kör `pnpm db:setup` efteråt om du vill fortsätta utveckla lokalt.

### Ändra behörigheter eller roller

Roller och behörigheter definieras i `packages/shared/src/permissions.ts`. Efter en ändring:

```bash
pnpm --filter @tm/db generate-seed
```

För en databas som redan är i drift skriver du dessutom en ny migrering som gör samma ändring. CI kontrollerar att den genererade filen stämmer med koden, och ett test kontrollerar att databasen gör det.

## Produktion (Azure, Sweden Central)

**Rekommenderad server:** Ubuntu 24.04 LTS på en Azure-VM med minst 2 vCPU och 4 GB minne (t.ex. B2s). 8 GB rekommenderas när den krypterade chatten (Synapse) läggs till i fas 3.

1. Skapa VM:en i regionen **Sweden Central**. I nätverksinställningarna öppnar du bara portarna 22 (SSH, helst begränsad till din IP-adress), 80 och 443.
2. Peka domänen (t.ex. `chat.trestadmeets.se`) till VM:ens publika IP-adress med en A-post.
3. Installera Docker på servern ([officiell guide](https://docs.docker.com/engine/install/ubuntu/)) och klona repot.
4. Skapa `.env` i repots rot med starka, unika värden:
   ```
   DOMAIN=chat.trestadmeets.se
   POSTGRES_PASSWORD=<openssl rand -base64 24>
   DB_APP_PASSWORD=<openssl rand -hex 24>
   DB_MIGRATOR_PASSWORD=<openssl rand -hex 24>
   APP_ENCRYPTION_KEY=<openssl rand -base64 32>
   ```
   `APP_ENCRYPTION_KEY` krypterar hemligheterna för tvåstegsverifiering. Förvara en kopia på ett säkert ställe utanför servern. Utan nyckeln måste alla aktivera tvåstegsverifiering på nytt.
5. Starta:
   ```bash
   cd infra && docker compose --env-file ../.env up -d --build
   ```
   Caddy hämtar HTTPS-certifikat automatiskt.
6. Skapa den första superadmin. Lösenordet visas en gång och måste bytas vid första inloggningen:
   ```bash
   docker compose --env-file ../.env run --rm api node apps/api/dist/cli/bootstrap-superadmin.js --username fornamn --name "För Efternamn"
   ```
   Kommandot fungerar bara så länge ingen superadmin finns. Därefter utses alla administratörer i adminpanelen.

### Säkerhetskopior

Säkerhetskopieringen är **inte** automatiserad än. Den planeras i fas 6, med nattlig `pg_dump` krypterad med `age` och lagrad i EU. Fram till dess kan du ta en kopia manuellt:

```bash
docker compose --env-file ../.env exec postgres pg_dump -U postgres trestad | gzip > trestad-$(date +%F).sql.gz
```

### Uppdatering

```bash
git pull && cd infra && docker compose --env-file ../.env up -d --build
```

Migreringar körs automatiskt innan API:t startar.

> **Obs:** Docker-filerna är skrivna och kontrollerade för syntax, men har ännu inte byggts och körts. Utvecklingsmiljön där plattformen byggs saknar Docker. Kör dem på en testserver innan skarp drift.
