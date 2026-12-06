# Trestad Meets – säker kommunikationsplattform

Privat intern kommunikationsplattform med end-to-end-kryptering, rollbaserad åtkomst,
kvällslista, säsongslista, förarregister och adminpanel.

## Status

| Fas | Innehåll | Status |
|---|---|---|
| 1 | Analys, arkitektur, datamodell, behörighets- och krypteringsmodell | Klar |
| 2 | Inloggning, sessioner, tvåstegsverifiering, roller, fysisk verifiering, adminpanel (användare, verifieringar, inbjudningar, revisionslogg) | **Klar** |
| 3 | Krypterad chatt (Matrix/E2EE), kanaler, gruppchattar, DM | Nästa |
| 4 | Kvällslista, säsongslista, förarregister | Planerad |
| 5 | Kanalhantering, moderering, notifikationer, sök, GDPR-export | Planerad |
| 6 | Sluttest, säkerhetsgranskning, backup | Planerad |

## Kom igång

Se [docs/installation.md](docs/installation.md).

```bash
pnpm install
pnpm dev:reset    # skapar utvecklingsdatabas med testkonton
pnpm dev          # http://localhost:3000
```

## Struktur

```
apps/api        Fastify-API (inloggning, behörigheter, administration)
apps/web        Next.js-klient (chatt, inställningar, adminpanel)
packages/shared Roller, behörigheter och valideringsscheman (delas av klient och server)
packages/db     SQL-migreringar med säkerhetsregler, migreringsverktyg
infra           Docker Compose, Caddy (HTTPS)
docs            Planering och dokumentation
```

## Dokumentation

1. [Analys och arkitektur](docs/01-analys-och-arkitektur.md)
2. [Databasmodell](docs/02-databasmodell.md)
3. [Roll- och behörighetsmodell](docs/03-behorighetsmodell.md)
4. [Krypteringsarkitektur](docs/04-krypteringsarkitektur.md)
5. [Säkerhetsrisker](docs/05-sakerhetsrisker.md)
6. [Utvecklingsplan](docs/06-utvecklingsplan.md)
7. [Installation och drift](docs/installation.md)
