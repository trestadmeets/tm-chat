# Fas 1 – Säkerhetsrisker och åtgärder

| # | Risk | Konsekvens | Åtgärd |
|---|---|---|---|
| R1 | Användare manipulerar API-anrop för att få roller | Obehörig åtkomst till interna kanaler och listor | Ingen användar-endpoint rör roller. Strikta scheman som avvisar okända fält. Behörighet deklareras per route och kontrolleras vid start. CHECK-constraint och triggers i databasen. Automatiska tester. |
| R2 | Administratör missbrukar sin roll | Felaktiga tilldelningar, intrång i integritet | Rankregler (admin kan inte ändra admin). Ingen självtilldelning. Hashkedjad revisionslogg som inte kan ändras. E2EE gör att admin inte kan läsa privata meddelanden. |
| R3 | Brute force och credential stuffing | Kontoövertagande | Rate limiting per IP och per konto (Redis, glidande fönster). Progressiv fördröjning och tillfällig låsning. Argon2id. 2FA obligatoriskt från Moderator och uppåt. Kontroll mot läckta lösenord (k-anonymitet, HIBP) som kan stängas av. |
| R4 | Stulen session | Kontoövertagande | Opak token, endast hash lagras. Cookie med `HttpOnly`, `Secure`, `SameSite=Lax` och prefixet `__Host-`. Rotation vid inloggning och vid ändrad behörighet. Utan "kom ihåg mig" gäller inloggningen i 12 timmar och kakan försvinner när webbläsaren stängs; med den gäller den i 30 dagar efter senaste användning. Kort inaktivitetstimeout för admin. Admin-åtgärder kräver ny 2FA-bekräftelse ("step-up"). |
| R5 | CSRF | Åtgärder utförs i användarens namn | SameSite-cookie + CSRF-token (double submit) + kontroll av `Origin`-huvudet på alla muterande anrop. |
| R6 | XSS | Stöld av sessioner eller nycklar i klienten | React escapar all text. Ingen `dangerouslySetInnerHTML`. Markdown renderas med en strikt vitlista. Strikt CSP med nonce och utan `unsafe-inline`. Trusted Types. Ingen tredjepartsskript. |
| R7 | SQL-injektion | Dataläckage | Endast parametriserade frågor (postgres.js taggade mallar). Inga strängkonkatenerade SQL-satser. Databasrollen har minsta möjliga rättigheter. |
| R8 | Skadliga bilagor | Skadlig kod, XSS via filer | Bilagor krypteras i klienten. Storleksgräns. Media serveras från en separat origin med `Content-Disposition: attachment` och `X-Content-Type-Options: nosniff`. Bilder visas efter dekryptering som `blob:`-URL, och bara JPEG/PNG/WebP/GIF visas direkt – annat laddas ner utan filtyp. Bilder ritas om så att EXIF/GPS tas bort. |
| R9 | Behörighetsförändring slår inte igenom direkt | Återkallad användare ser fortfarande data | perm_version i varje kontroll. WebSocket-händelse till klienten. Matrix-kick. Avstämningsjobb varje minut som fångar avvikelser. |
| R10 | Avvikelse mellan Trestad-databasen och Matrix-medlemskap | Fel personer i rum | Trestad är källan till sanning. Ett avstämningsjobb jämför och rättar avvikelser och larmar om dem. Användare kan inte själva gå med i rollstyrda rum (join rules `invite`, power levels styrs av backend-boten). |
| R11 | Komprometterad server levererar manipulerad klientkod | E2EE kan kringgås | CSP, SRI, reproducerbara byggen, tvåfaktor på driftkonton, minimal angreppsyta (bara port 443 öppen). |
| R12 | Förlorad återställningsnyckel | Historik förlorad | Tydlig introduktion. Påminnelser. Möjlighet att se nyckeln igen från en verifierad enhet. |
| R13 | Inbjudningslänkar läcker | Okända personer skapar konton | Länkar med kort giltighet och begränsat antal användningar, som kan återkallas. Konton får ändå bara BAS. |
| R14 | Personuppgifter (GDPR) | Böter, förtroendeskada | Dataminimering (reg.nr och kontakt är valfria och krypteras på fältnivå). Export och radering av egna data. Behandlingsregister. Hosting i EU. Gallringsregler för loggar (förslag: säkerhetslogg 12 månader). |
| R15 | Beroenden med sårbarheter | Intrång via tredjepartskod | Låsfil, `pnpm audit` och Dependabot i CI. Strix-skanning i CI (finns installerad) för varje pull request. |
| R16 | Synapse Admin API exponeras | Full kontroll över chattservern | Nås bara på det interna Docker-nätverket. Admin-token finns bara i API-tjänstens miljö. All användning loggas. |
| R17 | Testmiljöns snabbinloggning hamnar i produktion | Vem som helst loggar in som vilket konto som helst | Routerna `/dev/*` registreras bara med `DEV_SNABBINLOGGNING=på`, och API:t vägrar starta med flaggan om `NODE_ENV` inte är `development` eller om adressen är https. Produktionens compose sätter `NODE_ENV=production`. Testas automatiskt (`dev.test.ts`). |
| R18 | Pushnotiser läcker innehåll eller går till fel personer | Platser eller meddelanden syns på låsskärmen hos någon som inte får se dem | Servern räknar fram mottagarna ur samma behörigheter som styr kanalerna (`user_channel_access`), och kräver aktivt, verifierat konto och en giltig inloggning. Notisen innehåller aldrig plats eller meddelandetext. Innehållet krypteras för enheten (RFC 8291) så att Google, Apple och Mozilla inte kan läsa det. Prenumerationen hör till inloggningen och tas bort vid utloggning. Servern skickar bara till kända pushtjänster (vitlista över värdnamn, aldrig interna adresser). Synapse når API:t med en hemlig token (`MATRIX_HS_TOKEN`) och bara på det interna nätet. Testas i `push.test.ts`. |
| R19 | Någon för ut chatt, bilder eller annan information ur appen | Interna uppgifter sprids utanför gruppen | I appen (chatt, kanaler, tävlingar, adminpanel) kan text inte markeras, kopieras eller klippas ut, ingen högerklicks- eller långtrycksmeny visas, bilder kan inte dras ut eller laddas ner, och utskrift ger en tom sida. När appen inte är i förgrunden täcks den av en svart ruta, så att appväxlarens miniatyr och skärmdelning av ett annat fönster inte visar något. En svag vattenstämpel med personens alias och datum ligger över allt. **Begränsning:** ingen webbapp kan stoppa telefonens eller datorns egen skärmdump, eller någon som fotograferar skärmen. Vattenstämpeln gör att en läckt bild visar vem den kommer från. Den som kan tekniken kan också stänga av skyddet i sin egen webbläsare. Det som verkligen skyddar är behörigheterna på servern och krypteringen. |
| R20 | En plats läcker till allmänna kanaler, grupper eller DM | Fel personer får veta var racet är | Appen stoppar meddelanden med kartlänkar, koordinater och alla platser i registret, för alla utom administratörerna, innan de krypteras. Appen får bara saltade hashar, aldrig namnen, och alla platser skyddas lika så att ett stopp inte avslöjar vilken som gäller. Platser för *enbart förare* syns aldrig för publiken. Varje stoppat försök loggas utan text. **Begränsning:** kontrollen görs i appen (servern kan inte läsa krypterade meddelanden), så omskriven text, bilder och ändrade appar kommer förbi. Testas i `race.test.ts`. |

## Saker som måste bestämmas innan Fas 2

Se "Öppna frågor" i `06-utvecklingsplan.md`.

## IP-adresser

Ingen hel IP-adress sparas. API:t kortar adressen till nätet (/24 för IPv4, /48 för IPv6, t.ex. `83.250.12.0/24`) och krypterar nätet (AES-256-GCM, samma nyckel som övriga krypterade fält) innan något når databasen.

| Var | Vad som sparas |
|---|---|
| Sessioner, inloggningsförsök, säkerhetsloggen, revisionsloggen | Bara det krypterade nätet (`ip_enc`). Klartextkolumnen `ip_prefix` töms av databasen vid varje ny rad. |
| Gränser för antal anrop (Redis) | En HMAC av adressen, inte adressen, och bara i en minut. |
| API:ts logg | Metod och adress (URL), aldrig klientens IP. |
| Synapse (chatten) | Läser inte proxyns `X-Forwarded-For` (`x_forwarded: false`), så Synapse ser bara proxyns interna adress. Klientens IP hamnar aldrig i Synapses databas eller logg. |

- Nätet visas bara för **superadmin**, i revisionsloggen. Administratörer och alla andra ser det aldrig; API:t skickar det inte till dem.
- Äldre poster från innan krypteringen (migrering 0017) krypteras av API:t när det startar. Det är den enda ändring revisions- och säkerhetsloggen tillåter: ett nät i klartext byts mot samma nät krypterat, en gång per post, genom databasfunktionen `log_seal_ip`. Allt annat i posten måste vara oförändrat, och hashkedjan (som inte omfattar IP) är hel.
- Caddy (proxyn framför allt) skriver ingen åtkomstlogg.

