# Trestad Meets – säker kommunikationsplattform

Privat intern kommunikationsplattform med end-to-end-kryptering, rollbaserad åtkomst,
kvällslista, säsongslista, förarregister och adminpanel.

**Status:** Fas 1 (analys och planering) klar. Ingen applikationskod ännu.

## Dokumentation (Fas 1)
1. [Analys och arkitektur](docs/01-analys-och-arkitektur.md)
2. [Databasmodell](docs/02-databasmodell.md) · [SQL-utkast](docs/schema-utkast.sql) · [Databastester](docs/schema-test.sql)
3. [Roll- och behörighetsmodell](docs/03-behorighetsmodell.md)
4. [Krypteringsarkitektur](docs/04-krypteringsarkitektur.md)
5. [Säkerhetsrisker](docs/05-sakerhetsrisker.md)
6. [Utvecklingsplan och öppna frågor](docs/06-utvecklingsplan.md)

## Testa databasspärrarna
```bash
createdb trestad_test
psql -d trestad_test -f docs/schema-utkast.sql
psql -d trestad_test -f docs/schema-test.sql
```
