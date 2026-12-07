# Trestad Meets – säker kommunikationsplattform

Privat intern kommunikationsplattform med end-to-end-kryptering, rollbaserad åtkomst,
kvällslista, säsongslista, tävlingar med egna infokanaler och adminpanel.

## Status

| Fas | Innehåll | Status |
|---|---|---|
| 1 | Analys, arkitektur, datamodell, behörighets- och krypteringsmodell | Klar |
| 2 | Inloggning, sessioner, tvåstegsverifiering, roller, fysisk verifiering, adminpanel (användare, verifieringar, inbjudningar, revisionslogg) | **Klar** |
| 3 | Krypterad chatt (Matrix/E2EE), kanaler, gruppchattar, DM | **Pågår** – chatt, DM med förfrågningar, grupper, enhetsverifiering, krypterade bilagor, fästa meddelanden, @-förslag och lokal sökning, offentliga grupper, gruppbild och QR-verifiering och anonyma krypterade omröstningar klara; verifiering av andra användare återstår |
| 4 | Kvällslista, säsongslista, race hub (förare först, publiken efter), KVÄLLSLISTA som går ut efter 24 h, wipe av kanaler (fältkryptering, realtid, ingen kan lägga till sig själv) | **Klar** |
| 5 | Kanalhantering, moderering, notifikationer, sök, GDPR-export | **Pågår** – pushnotiser med inställningar, appen på hemskärmen (PWA), läckskydd för platser och POLIS-larm klara |
| 6 | Sluttest, säkerhetsgranskning, backup | Planerad |
| Extra | Tävlingar: egen infokanal per tävling, platsutskick, åtkomsten försvinner när tävlingen avslutas; event med buy-in, serviceavgift, live-prispott, alias i stället för namn, 5 minuters reservation, betalning via QR, utslagsträd eller lottade par, resultat, 100 poäng per vinst, live-leaderboard och årets leaderboard | **Klar** |

## Beta

Senaste betan finns under [Releases](https://github.com/trestadmeets/tm-chat/releases). Så kör du den med Docker: [docs/beta.md](docs/beta.md).

## Kom igång

Se [docs/installation.md](docs/installation.md).

Vill du bara klicka runt som de olika rollerna? Starta demon med `docker compose -f infra/docker-compose.demo.yml up --build` och följ [docs/testa-roller.md](docs/testa-roller.md).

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
infra           Docker Compose, Caddy (HTTPS), Synapse (mallar och regler)
e2e             Webbläsartester av den krypterade chatten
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
8. [Testa alla roller](docs/testa-roller.md)
9. [Beta med Docker](docs/beta.md)
