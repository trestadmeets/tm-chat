# Fas 1 – Konkret utvecklingsplan

Varje fas avslutas med fungerande, testad kod. Inga attrappknappar eller låtsasfunktioner. En fas räknas som klar först när dess tester passerar i CI.

## Fas 2 – Grundplattform
**Mål:** Inloggning, roller och verifiering fungerar fullt ut. Ingen chatt ännu.

1. Monorepo (pnpm), TypeScript strict, CI (typkontroll, test, bygge, beroendegranskning). ESLint och Prettier är ännu inte uppsatta.
2. Docker Compose: PostgreSQL, Redis, Caddy. Synapse förbereds men kopplas in i Fas 3.
3. Databasschema och migreringar enligt `02-databasmodell.md`, inklusive triggers, CHECK-constraints och databasroller.
4. Seed som bara skapar **struktur**: roller, behörigheter, kategorier och standardkanaler. **Inga användare och inga testbehörigheter i produktion.** Utvecklingsdata finns i ett separat skript som vägrar köra om `NODE_ENV=production`.
5. CLI-kommando `pnpm admin:bootstrap-superadmin`, som bara fungerar om det inte redan finns en superadmin.
6. Inbjudningar, registrering (ger alltid BAS), inloggning, utloggning, sessioner, TOTP, rate limiting, låsning vid upprepade misslyckanden.
7. Behörighetsmotor (`can(user, permission, resource?)`), routeskydd och cache med perm_version.
8. Profil: namn, avatar, status, tema.
9. App-skal: mörkt och ljust tema, layout för dator och mobil, navigering, svensk översättningsfil.
10. Adminpanelens grund: Översikt (riktiga siffror), Användarhantering, **Verifieringar** (alla flikar), rolltilldelning, individuella behörigheter, revisionslogg.
11. **Alla säkerhetstester i `03-behorighetsmodell.md` §7.**

## Fas 3 – Chatt med E2EE
1. Synapse privat (ingen federation, registrering av). JWT-inloggning från Trestad API. Application Service-bot med behörighet över rollstyrda rum.
2. Kanalsynk: Trestad-kanaler skapar och uppdaterar Matrix-rum. Behörigheter ger inbjudan eller kick. Avstämningsjobb.
3. Klient: matrix-js-sdk med rust-crypto. Introduktion av återställningsnyckel. Enhetsverifiering (QR/SAS). Krypterad nyckelbackup. Enhetslista med återkallning.
4. Kanaler, privata och offentliga gruppchattar, DM.
5. Svar, reaktioner, redigera och radera egna meddelanden, fästa meddelanden, "skriver…", tidsstämplar, olästa, @omnämnanden, bilagor (krypterade).
6. Gruppnamn, beskrivning, bild och deltagarhantering enligt behörighet.
7. Lokal krypterad sökning i meddelandeinnehåll.
8. Tester: två och tre klienter i Playwright verifierar att servern bara ser chiffertext, att en borttagen medlem inte kan läsa nya meddelanden och att en ny enhet kräver verifiering.

**Status:** Punkt 1–3 och 8 är klara (egna enheter verifieras med QR-kod, emoji eller återställningsnyckel). Punkt 4 klar. Punkt 5 klar. Punkt 6 klar (gruppbild är symbol och färg, inte foto). Punkt 7: lokal sökning klar (i minnet; inget index sparas på disk, så det finns inget att kryptera eller läcka). Dessutom: anonyma, krypterade omröstningar som bara administratörer skapar.

## Fas 4 – Listsystem
1. Kvällslistan: skapa kvällar, datum, beskrivning, deltagare och förare, status, interna anteckningar, filtrera på datum och status.
2. Säsongslistan: säsonger, deltagare, aktiv eller inaktiv, historik, sök, koppling till förare.
3. Förarregister: byggdes och togs sedan bort (migrering 0015). Bilen anges vid anmälan till en tävling.
4. Realtidsuppdatering via WebSocket.
5. Tester: varje roll × varje listoperation, inklusive att ingen kan lägga till sig själv.
6. Race hub: förvalda platser som släpps till förarna direkt och till publiken direkt, efter 5 eller 10 minuter eller egna minuter. KVÄLLSLISTA går ut efter 24 timmar.
7. Wipe av kanaler i tre steg med MFA, för intrång.

**Status:** Klar. Alla sju punkter är byggda och testade (`apps/api/test/lists.test.ts`, `apps/api/test/race.test.ts`, `e2e/listor.cjs` och `e2e/racehub.cjs`).

## Fas 5 – Adminpanel komplett
1. Kanalhantering: skapa, redigera, radera, dölja, arkivera, låsa, matris för roll- och användaråtkomst.
2. Gruppchatthantering.
3. Moderering: rapporter, varningar, radering av meddelanden (redaction, utan att läsa innehåll i rum där moderatorn inte är medlem).
4. Inbjudningshantering, plattformsinställningar, säkerhetsinställningar (endast superadmin).
5. Statistik och sökbar, exporterbar revisionslogg.
6. Notifikationer: inställningar per kanal, Web Push, notiser om roll- och inbjudningsändringar.
7. Global sök (användare, kanaler, grupper, förare, kvällar, säsonger).
8. GDPR: export och radering av egna data. PWA.

## Fas 6 – Sluttest och säkerhet
1. Fullständig testmatris för roller och behörigheter.
2. Krypteringstester och manuell granskning av nyckelflöden.
3. Mobil- och surfplattetester (Playwright med enhetsemulering).
4. Säkerhetstest av den driftsatta stagingmiljön med Strix: OWASP Top 10, API-tester, kodgranskning.
5. Återställning av backup till en tom miljö.
6. Driftdokumentation och installationsguide.

## Öppna frågor – behöver ditt beslut innan Fas 2

1. **Historik för nya kanalmedlemmar.** När någon får rollen FÖRARE, ska hen kunna se tidigare meddelanden i Förarlista?
   - **A (rekommenderas):** Nej. Strikt E2EE. Viktig information fästs eller läggs i "Intern information".
   - B: Ja, via experimentell nyckeldelning vid inbjudan (MSC3061). Mer komplext och mindre beprövat.
2. **Ska ALLMÄNT-kanalerna också vara E2EE?** Kravet säger ja, och det är planen. Men alla BAS-användare kan läsa dem, så skyddsvärdet är lägre. Utan E2EE där skulle nya medlemmar se hela historiken och servern kunna söka. Rekommendation: E2EE överallt för enkelhetens och konsekvensens skull.
3. **Hosting.** Har ni en server eller leverantör? Annars rekommenderas en VPS i EU (Hetzner eller Scaleway) med Docker Compose, ungefär 4 vCPU och 8 GB RAM för upp till några hundra användare.
4. **Domän och e-post** för inbjudningar och notiser (t.ex. via en EU-baserad SMTP-tjänst).
5. **Ungefärligt antal användare** idag och om tre år. Det påverkar dimensioneringen av kanaler och val av Synapse-arbetare.
6. **Mobil:** Räcker PWA (rekommenderas till att börja med), eller krävs appar i App Store och Google Play?
7. **Ska moderatorer se adminpanelen** (begränsad vy med bara rapporter och varningar)? Förslag: ja.

## Tidsuppskattning

För en utvecklare på heltid med AI-stöd: Fas 2 ≈ 2–3 veckor, Fas 3 ≈ 4–6 veckor, Fas 4 ≈ 2 veckor, Fas 5 ≈ 3 veckor, Fas 6 ≈ 2 veckor. Totalt ungefär 3–4 månader till en produktionsfärdig version. Krypteringsdelen (Fas 3) har störst osäkerhet.
