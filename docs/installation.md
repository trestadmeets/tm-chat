# Installation och drift

## Lokal utveckling

**Krav:** Node 22, pnpm 10, PostgreSQL 16, Redis 7 och Python 3.12 (för Synapse) lokalt.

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
   Kommandot **raderar** utvecklingsdatabasen och skapar den på nytt. Testkontona är `admin` (superadmin), `erik` och `sara` (förare med listor), `ali` (moderator), `johan` (verifierad utan roller) och `maja` (inte verifierad, ser bara väntevyn), alla med lösenordet `utveckling-1234`. Skriptet vägrar köra i produktion.
4. Starta API och webb:
   ```bash
   pnpm dev
   ```
   Öppna http://localhost:3000. Konton med rollen MODERATOR eller högre måste aktivera tvåstegsverifiering vid första inloggningen.

### Krypterad chatt (Synapse)

Chatten kräver en lokal Synapse. Utan den fungerar resten av plattformen, och chatten visar att den är avstängd.

1. Fyll i Matrix-värdena i `.env` (se `.env.example`). Hemligheterna skapas med `openssl rand -hex 32`.
2. Skapa Synapses databas och roll (kan köras om):
   ```bash
   PGHOST=127.0.0.1 PGUSER=postgres PGPASSWORD=postgres SYNAPSE_DB_PASSWORD=<samma som i .env> sh infra/synapse/init-db.sh
   ```
3. Installera Synapse i en egen Python-miljö:
   ```bash
   python3 -m venv .dev/synapse-venv
   .dev/synapse-venv/bin/pip install "matrix-synapse[postgres]==1.166.0" authlib
   ```
4. Skapa konfigurationen från mallarna och en signeringsnyckel:
   ```bash
   set -a; . ./.env; set +a
   .dev/synapse-venv/bin/python infra/synapse/render.py .dev/synapse
   PYTHONPATH=infra/synapse/modules .dev/synapse-venv/bin/python -m synapse.app.homeserver -c .dev/synapse/homeserver.yaml --generate-keys
   ```
5. Starta:
   ```bash
   PYTHONPATH=infra/synapse/modules .dev/synapse-venv/bin/python -m synapse.app.homeserver -c .dev/synapse/homeserver.yaml
   ```

Webben skickar `/_matrix/client/*` vidare till Synapse, så allt nås via http://localhost:3000.

### Pushnotiser och appen på hemskärmen

1. Skapa VAPID-nycklarna en gång och lägg dem i `.env`:
   ```bash
   pnpm --filter @tm/api vapid
   ```
   Byt dem inte i onödan: då måste alla slå på notiserna igen. Utan nycklar är pushnotiserna avstängda, och resten fungerar.
2. `MATRIX_APPSERVICE_URL` (standard i `.env.example`: `http://127.0.0.1:4000/matrix-as`) talar om för Synapse vart chattens händelser ska skickas, så att API:t kan skicka notiser om nya meddelanden. Kör `render.py` igen och starta om Synapse efter att du ändrat den.
3. Notiser kräver https, eller `localhost`. På iPhone fungerar de bara i appen på hemskärmen, från iOS 16.4.

### Tester

```bash
pnpm --filter @tm/api test
```

Testerna körs mot en riktig PostgreSQL och Redis. Varje testfil får en egen, tillfällig databas. Lösenorden för databasrollerna läses från `.env`. Chattesterna körs mot Synapse om den är konfigurerad i `.env` (sätt `TEST_MATRIX=av` för att hoppa över dem).

Webbläsartesterna i `e2e/` körs mot en körande utvecklingsmiljö (webb, API och Synapse) och kräver nyskapade testkonton. Stoppa `pnpm dev`, kör `pnpm dev:reset`, starta `pnpm dev` igen och kör sedan ett av testerna (återställ före varje):

```bash
pnpm --filter @tm/e2e chatt
```

```bash
pnpm --filter @tm/e2e samtal
```

```bash
pnpm --filter @tm/e2e verifiering
```

```bash
pnpm --filter @tm/e2e tavling
```

```bash
pnpm --filter @tm/e2e bilagor
```

```bash
pnpm --filter @tm/e2e fasta
```

```bash
pnpm --filter @tm/e2e grupper
```

```bash
pnpm --filter @tm/e2e qr
```

```bash
pnpm --filter @tm/e2e pingar
pnpm --filter @tm/e2e omrostning
pnpm --filter @tm/e2e listor
pnpm --filter @tm/e2e racehub
pnpm --filter @tm/e2e forfragan
pnpm --filter @tm/e2e registrering
```

QR-testet startar Chromium med en låtsaskamera som får en bild av den andra enhetens QR-kod.

Skärmbilder hamnar i `e2e/skarmbilder/`.

### Testa som alla roller

`pnpm dev:reset` skapar ett konto för varje roll. Med `DEV_SNABBINLOGGNING=på` i `.env` loggar du in som vilket av dem som helst med ett klick på inloggningssidan och byter konto med fliken i högerkanten. Det fungerar bara med `NODE_ENV=development` och en http-adress; API:t vägrar annars starta. Se [testa-roller.md](testa-roller.md), som också beskriver en färdig Docker-demo (`infra/docker-compose.demo.yml`).

### Ändra behörigheter eller roller

Roller och behörigheter definieras i `packages/shared/src/permissions.ts`. Efter en ändring:

```bash
pnpm --filter @tm/db generate-seed
```

För en databas som redan är i drift skriver du dessutom en ny migrering som gör samma ändring. CI kontrollerar att den genererade filen stämmer med koden, och ett test kontrollerar att databasen gör det.

## Produktion (Azure, Sweden Central)

**Rekommenderad server:** Ubuntu 24.04 LTS på en Azure-VM med minst 2 vCPU och 4 GB minne (t.ex. B2s). 8 GB rekommenderas eftersom den krypterade chatten (Synapse) körs på samma server.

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
   MATRIX_JWT_SECRET=<openssl rand -hex 32>
   MATRIX_AS_TOKEN=<openssl rand -hex 32>
   MATRIX_HS_TOKEN=<openssl rand -hex 32>
   SYNAPSE_DB_PASSWORD=<openssl rand -hex 24>
   SYNAPSE_MACAROON_SECRET=<openssl rand -hex 32>
   SYNAPSE_FORM_SECRET=<openssl rand -hex 32>
   VAPID_SUBJECT=mailto:<driftens e-post>
   ```
   För pushnotiser: skapa VAPID-nycklarna en gång och lägg till `VAPID_PUBLIC_KEY` och `VAPID_PRIVATE_KEY` i `.env`:
   ```bash
   cd infra && docker compose --env-file ../.env run --rm --no-deps api node apps/api/dist/cli/vapid.js
   ```
   Utan dem är notiserna avstängda. Byt dem inte i onödan: då måste alla slå på notiserna igen.

   `DOMAIN` blir också Matrix-servernamnet och kan inte bytas i efterhand utan att chatten börjar om från noll.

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
docker compose --env-file ../.env exec postgres pg_dump -U postgres synapse | gzip > synapse-$(date +%F).sql.gz
```

Spara också volymen `synapsedata` (Synapses signeringsnyckel och krypterade bilagor). Meddelandena i Synapse är chiffertext.

### Uppdatering

```bash
git pull && cd infra && docker compose --env-file ../.env up -d --build
```

Migreringar körs automatiskt innan API:t startar.

> **Obs:** Synapse-avbildningen (`infra/Dockerfile.synapse`) är byggd och provkörd: den startar, skapar sin konfiguration och signeringsnyckel och tillåter bara JWT-inloggning. Hela `docker compose`-uppsättningen har däremot ännu inte körts från början till slut. Kör den på en testserver innan skarp drift.
