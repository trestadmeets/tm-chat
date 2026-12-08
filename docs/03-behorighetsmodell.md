# Fas 1 – Roll- och behörighetsmodell

## 1. Grundprinciper

1. **Alla nya konton får exakt en roll: BAS.** Detta görs i samma transaktion som kontot skapas.
2. **Inga ansökningar.** Det finns ingen endpoint, tabell, knapp, meny eller formulär där en användare kan ansöka om, begära eller påverka en roll eller verifiering.
3. **Endast administratörer tilldelar roller,** efter fysisk verifiering. Varje roll tilldelas och återkallas separat.
4. **Servern avgör alltid.** Frontend döljer bara det användaren ändå inte får göra.
5. **Roller kombineras additivt.** Effektiva behörigheter är unionen av alla aktiva roller plus individuella `allow`, minus individuella `deny`. Deny vinner.
6. **Villkorade roller:** FÖRARE, KVÄLLSLISTA och SÄSONGSLISTA ger bara behörigheter när verifieringsstatusen är `verifierad`. Om verifieringen återkallas slutar rollerna verka direkt, även innan de formellt tas bort.
7. **Ingenting syns före fysisk verifiering.** En person som inte är verifierad ser bara en väntevy med texten "Kontakta en administratör för verifiering på plats" och en personlig QR-kod. Servern lämnar inte ut kanaler, samtal, chatt eller några behörigheter till personen, inte ens via individuella undantag. Efter verifieringen får personen de allmänna kanalerna, direktmeddelanden och grupper (BAS), och administratören ger därefter de roller personen ska ha.
8. **Alias i stället för namn.** Varje medlem väljer ett alias när kontot skapas, och det är det enda andra ser: i chatten, i tävlingar och på leaderboards. Registreringen säger tydligt att man inte ska använda sitt riktiga namn. Aliaset är unikt i plattformen, 2–24 tecken (bokstäver, siffror, mellanslag, punkt, bindestreck, understreck) och får inte vara samma som användarnamnet. Användarnamnet syns också (som @användarnamn) och har samma uppmaning. Tekniskt lagras aliaset i `user_profiles.display_name`.
9. **Utbyggbart:** Nya roller och nya behörighetsnycklar läggs till som data i databasen, inte som kod med `if role === ...`.

## 2. Roller

| Roll | Rank | Kräver verifiering | Kan tilldelas av | Tilldelas automatiskt |
|---|---|---|---|---|
| BAS | 0 | Nej | Systemet vid registrering | **Ja, endast denna** |
| FÖRARE | 10 | Ja | Administratör, Superadmin | Nej |
| KVÄLLSLISTA | 10 | Ja | Administratör, Superadmin | Nej. Går ut automatiskt 24 timmar efter tilldelning. |
| SÄSONGSLISTA | 10 | Ja | Administratör, Superadmin | Nej. Gäller tills en administratör tar bort den. |
| MODERATOR | 50 | Ja | Administratör, Superadmin | Nej |
| ADMINISTRATÖR | 80 | Ja | **Endast Superadmin** | Nej |
| SUPERADMIN | 100 | Ja | **Endast Superadmin** (den första skapas via CLI vid installation) | Nej |

**Regler för att hantera andra användare:**
- Ingen får ändra sina egna roller, behörigheter eller sin egen verifiering, inte ens en superadmin. Detta är spärrat både i koden och i databasen.
- En administratör får bara hantera användare med lägre högsta rank än sin egen. En administratör kan alltså inte ändra en annan administratör.
- Den sista aktiva superadmin kan inte tas bort eller inaktiveras.

## 3. Behörighetsnycklar och standardtilldelning

✓ = ingår i rollen. Behörigheterna är kumulativa i praktiken eftersom användaren alltid har BAS. **Även BAS-behörigheterna och de allmänna kanalerna gäller först när personen är fysiskt verifierad.**

| Behörighet | BAS | FÖR | KVÄ | SÄS | MOD | ADM | SUP |
|---|---|---|---|---|---|---|---|
| `profile.edit_own` | ✓ | | | | | | |
| `channel.public.read` / `.write` (ALLMÄNT, bl.a. Fordonsfrågor) | ✓ | | | | | | |
| `dm.send` | ✓ | | | | | | |
| `group.create_private` (skapa grupper) | | | | | | ✓ | ✓ |
| `group.create_public` (skapa offentliga grupper, göra en grupp offentlig) | | | | | | ✓ | ✓ |
| Läsa Förarlista och Intern information (bara administratörer skriver) | | ✓ | | | | ✓ | ✓ |
| `driver.self.view` (egen förarprofil) | | ✓ | | | | | |
| `competition.view` / `competition.join` (se tävlingar, anmäla sig) | | ✓ | | | | ✓ (view) | ✓ (view) |
| `driver.registry.view` (lista förare, utan reg.nr och kontaktuppgifter) | | ✓ | | | | ✓ | ✓ |
| Läsa infokanalen Kvällslista (bara administratörer skriver) | | | ✓ | | | ✓ | ✓ |
| Läsa infokanalen Säsongslista (bara administratörer skriver) | | | | ✓ | | ✓ | ✓ |
| `evening.view` / `season.view` (sidorna för kvällar och säsonger) | | | | | | ✓ | ✓ |
| `mention.everyone` (pinga @alla och roller, t.ex. @Förare) | | | | | | ✓ | ✓ |
| `poll.create` (skapa anonyma omröstningar) | | | | | | ✓ | ✓ |
| `race.manage` (race hubben: lägga in och släppa platser) | | | | | | ✓ | ✓ |
| `channel.wipe` (wipea en kanal, kräver ny MFA-kod) | | | | | | | ✓ |
| `moderation.reports.handle` | | | | | ✓ | ✓ | ✓ |
| `moderation.messages.redact` (i tilldelade kanaler) | | | | | ✓ | ✓ | ✓ |
| `moderation.warnings.manage` | | | | | ✓ | ✓ | ✓ |
| `channel.moderator.read` (Moderatorchatt) | | | | | ✓ | ✓ | ✓ |
| `admin.panel.access` | | | | | ✓ (begränsad vy) | ✓ | ✓ |
| `user.manage` (skapa, redigera, inaktivera) | | | | | | ✓ | ✓ |
| `verification.manage` | | | | | | ✓ | ✓ |
| `role.assign.forare` / `.kvallslista` / `.sasongslista` / `.moderator` | | | | | | ✓ | ✓ |
| `role.assign.administrator` / `.superadmin` | | | | | | | ✓ |
| `permission.override.manage` | | | | | | ✓ | ✓ |
| `channel.manage` / `group.manage` | | | | | | ✓ | ✓ |
| `evening.manage` / `season.manage` | | | | | | ✓ | ✓ |
| `driver.registry.manage`, `driver.sensitive.read` (reg.nr, kontakt), `driver.notes.read` | | | | | | ✓ | ✓ |
| `invitation.manage` | | | | | | ✓ | ✓ |
| `competition.manage` (öppna och ändra event, serviceavgift, lotta) / `competition.payments` (skanna, godkänna, neka) / `competition.results` (föra in resultat) | | | | | | ✓ | ✓ |
| `audit.view`, `stats.view` | | | | | | ✓ | ✓ |
| `channel.admin.read` (Administratörschatt) | | | | | | ✓ | ✓ |
| `settings.platform.manage` | | | | | | ✓ | ✓ |
| `settings.security.manage`, `settings.system.manage` | | | | | | | ✓ |

Exakt vem som ser vad i varje kanal styrs av `channel_role_access` och kan ändras per kanal i adminpanelen. Tabellen ovan visar standardstrukturen.

**Obs:** KVÄLLSLISTA och SÄSONGSLISTA ger bara läsåtkomst till sin infokanal, där race hubben visar var racet är. Publiken köper in sig, och en administratör ger rollen efter betalning. Ingen kan lägga till sig själv, inte heller administratörer (CHECK-constraint).

## 4. Så beräknas åtkomst vid varje anrop

```
effektiva_behörigheter(user) =
    om user.status != 'aktiv'  → ∅
    roller = aktiva user_roles (revoked_at IS NULL)
    om verifiering != 'verifierad' → ta bort roller med requires_verification
    P = ∪ role_permissions(roller) ∪ overrides(allow)
    P = P − overrides(deny)
```

- Resultatet cachas i Redis med nyckeln `perm:{userId}:{perm_version}`. Varje rolländring räknar upp `users.perm_version` i samma transaktion, så att gammal cache aldrig används.
- **Varje** skyddad endpoint deklarerar en behörighet: `route.get('/evenings', { requires: 'evening.view' }, …)`. En startkontroll gör att servern vägrar starta om någon route saknar deklaration, så att en route aldrig kan vara oskyddad av misstag.
- Objektnivå kontrolleras separat. Exempel: att läsa en kanal kräver både rätt behörighet och åtkomst till just den kanalen.

## 5. Omedelbar återkallning

När en roll återkallas sker följande i ordning:
1. Transaktion: `user_roles.revoked_at` sätts, `perm_version` räknas upp och en post skrivs i revisionsloggen.
2. Behörighetscachen blir ogiltig direkt (ny version).
3. En WebSocket-händelse `permissions.changed` skickas till användarens öppna sessioner. Klienten hämtar om behörigheter och stänger skyddade vyer.
4. Avstämningsjobbet tar bort användaren från berörda Matrix-rum (kick). Övriga klienter roterar då rummets Megolm-nyckel automatiskt, så att användaren inte kan läsa nya meddelanden.
5. Övriga roller påverkas inte. Att ta bort KVÄLLSLISTA rör inte SÄSONGSLISTA och tvärtom.

## 6. Verifieringsflöde (endast administratör)

```
Registrering ──► BAS + status "ej_verifierad"  (appen visar bara väntevyn + QR-kod)
                                        │  (admin träffar personen fysiskt)
                                        ▼
       Adminpanel → Verifieringar → [Skanna QR-kod] eller öppna användaren
         ├─ [Markera väntar på fysisk verifiering]   (valfritt, bara admin)
         ├─ [Verifiera person]          → "verifierad"
         ├─ [Avslå verifiering]         → "avslagen"
         └─ [Återkalla verifiering]     → "aterkallad" (alla villkorade roller slutar verka)
       Separata reglage, aktiva först när personen är verifierad:
         ☐ FÖRARE   ☐ KVÄLLSLISTA   ☐ SÄSONGSLISTA   ☐ MODERATOR
       Varje ändring: bekräftelsedialog + valfri intern anteckning → revisionslogg
```

**Registrering.** Vem som helst kan skapa ett konto från inloggningssidan, utan inbjudan. Kontot får bara BAS och ser ingenting förrän en administratör har verifierat personen fysiskt: inga kanaler, inga tävlingar, ingen meny. Varje sådant konto loggas som `konto.registrerat_oppet`. Med `OPPEN_REGISTRERING=av` krävs en inbjudan, som förut. Inbjudningar fungerar i båda lägena.

**QR-koden** identifierar bara personen. Den är signerad av servern, gäller i fem minuter (en gammal skärmbild fungerar inte) och kan bara slås upp av den som har behörigheten `verification.manage`. Skanningen ändrar ingenting och loggas i revisionsloggen. Administratören kontrollerar sedan personen på plats och trycker på Verifiera person. Det är ingen ansökan: användaren kan inte skicka något med koden.

Verifieringsöversikten i adminpanelen har flikar för: Ej verifierade · Verifierade · Förare · Kvällslistan · Säsongslistan · Avslagna · Återkallade. Varje rad visar profilbild, namn, användarnamn, roller, status, datum för senaste verifiering och ansvarig administratör.

## 7. Tävlingar (buy-in och prispott)

Administratörer öppnar ett event med namn, beskrivning, buy-in, serviceavgift i procent och (valfritt) max antal förare. Prispotten räknas fram av databasen: summan av godkända buy-ins minus serviceavgiften (avgiften avrundas nedåt till hela kronor). Alla med tillgång ser potten och antal betalda live; bara crew ser inbetalt, avgift, reservationer och registreringsnummer.

```
Förare: Gå med → alias, bilmärke, bilmodell, reg.nr → OBS: platsen reserveras i 5 minuter
        → QR-kod + "Kontakta crew för betalning" + nedräkning
Crew:   Skanna betalning → förare, bil, reg.nr, belopp, tid kvar → Godkänn / Neka
        Ingen betalning inom 5 minuter → platsen släpps, föraren har ingen plats
Admin:  Stäng anmälan → Lotta (utslagsträd eller lottade par) → crew för in resultat
        → leaderboarden uppdateras live hos alla
```

**Alias.** Föraren anmäler sig bara med bil och registreringsnummer; namnet i tävlingen är kontots alias (se princip 8). Aliaset visas på startlistan, i heaten och på leaderboarden, och även för crew vid betalningen och i förarlistan. Byter man alias syns det nya överallt; det som gällde vid anmälan sparas i anmälan. Kopplingen mellan alias och konto finns bara i databasen och i revisionsloggen, som bara de med `audit.view` kan läsa.

**Poäng.** Varje vunnet heat ger **100 poäng**. I lottade par räknas friplatsen som en vinst; i utslagsträdet ger en frirond inga poäng.

**Årets leaderboard** (`/tavlingar/topplista`) summerar poängen från alla tävlingar som har lottats under kalenderåret (svensk tid), per alias. Vid lika poäng går fler segrar före; en seger är att vinna ett utslagsträd eller att vara etta när en tävling med lottade par avslutas. Den uppdateras live och tidigare år kan väljas.

**Format.** Admin väljer format när eventet skapas (kan ändras fram till lottningen):

- *Utslagsträd* – hela trädet lottas på en gång med kryptografisk slump. Antalet platser rundas upp till närmaste tvåpotens och de som blir över får frirond (en frirond möter aldrig en annan frirond). Vinnaren flyttas automatiskt till nästa heat. Leaderboarden sorterar efter hur långt man kommit (vinnare, final, semifinal …) och sedan antal vinster.
- *Lottade par* – en omgång lottas i taget när alla resultat i förra omgången är inne. Vid udda antal får den som haft färst frironder friplatsen (räknas som vinst), och par som redan mötts undviks när det går. Leaderboarden sorterar på vinster och sedan förluster.

Crew för in vinnaren i varje heat. Lottningen kan göras om (utslagsträd) eller senaste omgången tas bort (lottade par) så länge inga resultat finns.

Reglerna ligger i databasen (triggern `competition_entry_rules`), inte bara i API:t:

- Bara fysiskt verifierade med rollen FÖRARE kan anmäla sig, och bara medan anmälan är öppen.
- En anmälan börjar alltid som reserverad; reservationstiden sätts av databasen till exakt fem minuter och kan inte förlängas.
- En aktiv anmälan per person och tävling. Den sista platsen kan inte tas av två samtidigt (raden för tävlingen låses).
- Bara någon annan än föraren kan godkänna eller neka – inte heller en administratör kan godkänna sin egen betalning. En utgången reservation kan inte godkännas.
- Buy-in kan inte ändras när någon har betalat. Belopp, bil och förare kan inte ändras i efterhand.
- Registreringsnumret lagras krypterat (AES-256-GCM) och visas bara för crew.
- Heat lottas bara när anmälan är stängd, och bara betalda förare kan lottas in. Efter lottningen kan anmälan inte öppnas igen och formatet inte ändras.
- Ingen kan föra in eller ändra resultat i ett heat där den själv kör (triggern `competition_match_rules`). Ett resultat som redan förts vidare i utslagsträdet kan inte ändras förrän nästa heat har rättats, och heat med resultat kan inte tas bort.
- En avslutad tävling är låst men syns kvar med slutresultatet.
- Betalkoden är signerad av servern och gäller bara under reservationen. Skanning, godkännande, nekande, nya event, ändringar, lottningar och varje resultat (med värdet före och efter) loggas i revisionsloggen.

Det finns ingen ansökan om förarrollen här: den som inte är förare ser inga tävlingar alls.

### Tävlingens infokanal

Varje tävling får en egen kanal under kategorin TÄVLINGAR. Den skapas av databasen när tävlingen skapas och heter som tävlingen. Bara administratörer skriver där.

| Vem läser | När |
|---|---|
| Förare som har betalat sin plats | Från det att betalningen godkänns, tills tävlingen avslutas |
| KVÄLLSLISTA och SÄSONGSLISTA (publiken) | Om administratören kryssar i **Skicka även till publiken**, tills tävlingen avslutas |
| Övriga med rollen FÖRARE | Aldrig. Tävlingens info går aldrig till förarna. |
| ADMINISTRATÖR och SUPERADMIN | Alltid, och de skriver |
| MODERATOR | Aldrig. Moderatorer sköter de allmänna kanalerna. |

- Det enda valet administratören har är publiken. Det finns ingen ruta för förarna (kolumnen `info_to_drivers` togs bort i migrering 0018).
- När tävlingen avslutas försvinner kanalen för de betalda förarna och för publiken. Den finns kvar, med historiken, för administratörerna. Rollen FÖRARE påverkas inte: den tilldelas bara av en administratör.
- Vilka roller som får läsa räknas fram av triggern `competition_channel_sync` ur tävlingens kryssruta och status. Rollåtkomsten ändras alltså bara genom tävlingen, och ändringen loggas som `tavling.andrad`.
- Betalda förare får läsrätt i `user_channel_access`, samma funktion som styr kanallistan och medlemskapet i det krypterade rummet. En reservation räcker inte.
- Kanalen kan inte flyttas till en annan tävling (triggern `channel_competition_immutable`).
- När en betalning godkänns eller en kryssruta ändras synkas chattrummet direkt: nya läsare bjuds in, och de som inte längre får läsa tas bort ur rummet.

### Platser i tävlingens kanal

Administratören släpper platser från tävlingen (Adminpanelen → Tävlingar → tävlingen → **Ny plats**). Ett sådant utskick hör till tävlingen (`race_releases.competition_id`) och visas i tävlingens kanal. Är publiken ikryssad visas det också i Kvällslista och Säsongslista. Det visas aldrig i Förarlista. Det kan inte flyttas till en annan tävling eller till race hubben (triggern `race_release_competition_immutable`).

| Vem ser platsen | När |
|---|---|
| Betalda förare, administratörer | Direkt |
| KVÄLLSLISTA och SÄSONGSLISTA, om **Skicka även till publiken** är ikryssad, i tävlingens kanal och i sina listor | Efter den fördröjning administratören väljer, eller direkt med **Skicka nu** |
| Övriga förare | Aldrig |
| Alla andra | Aldrig |

API:t kontrollerar läsrätten till tävlingens kanal vid varje hämtning, så det räcker inte att känna till tävlingens id. Kryssas publiken ur efteråt, eller avslutas tävlingen, ser publiken inte längre platsen. Utskick loggas som `race.slappt` med tävlingen.

### Läckskydd för platser

Platser ska bara delas i Förarlista, Kvällslista, Säsongslista och tävlingarnas kanaler. I allmänna kanaler, grupper och direktmeddelanden stoppar appen ett meddelande innan det krypteras och skickas om det innehåller:

- en kartlänk (Google Maps, Apple Kartor, Waze, OpenStreetMap, Bing, HERE, hitta.se, Eniro, what3words, `geo:`),
- koordinater (decimalgrader med minst tre decimaler, grader/minuter) eller en plus-kod,
- namnet, adressen, gatan eller kartlänken för **någon av platserna i race hubbens register** (utom arkiverade), eller en plats som släppts de senaste 24 timmarna. Även ihopskrivet eller med mellanrum ("G K N", "g.k.n").

Skyddet gäller alla platser och alla personer, inte bara den plats som gäller nu och inte bara de som ser den. Annars skulle den som inte ser platsen kunna skriva den fritt, och ett stoppat meddelande skulle avslöja vilken plats som gäller.

Appen får aldrig platsernas namn. `GET /race/guard` svarar med SHA-256-hashar av varianterna (namn, adress, gata, med och utan mellanslag, kartlänk) och ett salt som är nytt för varje anrop. Appen hashar varje ordföljd på 1–8 ord i meddelandet på samma sätt och jämför. Uppdelningen finns på ett ställe (`packages/shared/src/placeGuard.ts`) och används av både server och app. Filnamnet på en bilaga kontrolleras också.

**Administratörer och superadmin är undantagna** (de har `race.manage`). De måste kunna skicka kartlänkar, koordinater och namn för hand om ett system krånglar. Servern avgör undantaget (`GET /race/guard` svarar `exempt`).

Texten ligger kvar i rutan och personen får veta varför. Varje stoppat försök loggas i revisionsloggen som `plats.lackforsok` med typ (kartlänk, koordinater, plats) och var (kanal, grupp, DM), aldrig med texten. API:t tar inte emot någon text i loggningen.

**Begränsningar.** Meddelandena är krypterade hela vägen, så servern kan inte läsa dem och kontrollen måste göras i appen. Korta namn som "GKN" går att gissa fram ur hasharna för den som kan tekniken. Det avslöjar då att platsen finns i registret, inte att den gäller nu. Den stoppar misstag och vanliga försök, men inte den som avsiktligt kringgår den: en ändrad app, en skärmdump eller bild, eller omskriven text ("gé ka enn"). Det som skyddar platsen är därför också att den bara visas för dem som får se den, och att läckförsök syns i loggen.

### POLIS-larm

I Förarlista, Kvällslista, Säsongslista och tävlingskanalerna har administratörer och superadmin (`alert.police`) en blå **POLIS**-knapp. Den skickar bilden "POLIS PÅ PLATS – invänta ny info" till alla infokanaler på en gång, oavsett i vilken av dem knappen trycks.

- Servern väljer kanalerna: Förarlista, Kvällslista, Säsongslista och tävlingskanalerna för tävlingar som inte är avslutade. Bara kanaler som redan finns kommer med, och inga skapas. Kanaler som stängts efter en wipe och kanaler personen inte får skriva i hoppas över.
- Bilden krypteras i administratörens app och laddas upp en gång. Meddelandet krypteras sedan för varje rum för sig, så bara de som får läsa kanalen ser det.
- Larmet loggas som `larm.polis` med kanalerna. Kom det inte fram till någon kanal visas det med ett kryss, så att administratören kan skicka bilden där för hand.

### Skrivskyddade kanaler och pingar

- I **Förarlista**, **Intern information**, **Kvällslista** och **Säsongslista** skriver bara administratörer. Förare, kvällslistan och säsongslistan läser. Kanalerna heter som listorna: Förarlista, Kvällslista och Säsongslista. Skrivrätten styrs av rummens behörighetsnivåer i Synapse, så ett skrivförsök från någon annan nekas av servern, oavsett app.
- Alla kan nämna en person med `@Alias`. Bara administratörer (`mention.everyone`) kan pinga **@alla** och roller: **@Förare**, **@Kvällslista**, **@Säsongslista**, **@Moderator** och **@Administratör**. Det fungerar i alla kanaler och samtal där administratören kan skriva.
- Meddelandena är krypterade, så servern kan inte se vad som pingas. Kontrollen görs därför hos mottagaren: API:t intygar vilka som har `mention.everyone` (`/matrix/members`), och mottagarens app räknar bara en grupp-ping som ping om avsändaren har den. Skriver någon annan "@alla" blir det vanlig text som inte pingar någon. Serverns egna räkning av omnämnanden används inte.
- Alias som kan förväxlas med en roll eller @alla (t.ex. "alla", "Förare", "admin") går inte att välja.

### Grupper

- **Bara administratörer skapar grupper och kanaler.** Ingen annan (inte BAS, förare eller moderatorer) kan skapa en grupp eller kanal; API:t och databasen kräver `group.create_private`/`group.create_public` respektive `channel.manage`, som bara administratörer har. Direktmeddelanden mellan två personer kan alla verifierade starta.
- **Meddelandeförfrågningar:** ett nytt direktmeddelande är en förfrågan. Mottagaren ser det som skrivits, men kan inte svara förrän hen godkänner, och skickar inga läskvitton innan dess. Godkänner hen fortsätter samtalet med det som redan skrivits. Avböjer hen arkiveras samtalet och båda tas bort ur rummet. Avsändaren kan senare skicka en ny förfrågan (ett nytt samtal). Skriver mottagaren själv till avsändaren räknas det som ett godkännande. Bara mottagaren av ett DM kan ha en obesvarad förfrågan, och ett godkännande kan inte tas tillbaka (`conversation_accept_rules`).
- **Privata grupper:** administratören som skapar gruppen blir ägare. Bara ägaren (eller en administratör med `group.manage`) lägger till och tar bort medlemmar.
- **Offentliga grupper:** skapas av administratörer (`group.create_public`). Alla verifierade kan hitta dem och gå med eller lämna själva. Att gå med i en grupp är inte en roll och ger ingen behörighet utanför gruppen. Den som går med blir aldrig ägare. Ägaren kan alltid göra gruppen privat igen; att göra den offentlig kräver behörigheten.
- Medlemskap avgörs av API:t och databasen. Ingen kan gå med direkt i Matrix (rummen är bara för inbjudna, och bara tjänstekontot bjuder in). En kanal (rollstyrd) kan aldrig göras om till en grupp, inte ens direkt i databasen (`channel_kind_rules`).
- Nya medlemmar ser bara det som skrivs efter att de gått med.
- **Gruppbild** är en symbol och en färg ur en fast lista. Foton används inte: rummets tillstånd i Matrix är inte krypterat, och ett foto kan avslöja vilka som är med.
- Ägaren fäster meddelanden i sin grupp; i kanaler gör moderatorer och administratörer det.

### Omröstningar

- Bara administratörer (`poll.create`) skapar omröstningar, och bara där de kan skriva. Databasen kontrollerar båda delarna (`poll_create_rules`), så det går inte att kringgå via API:t.
- Alla som kan läsa kanalen, eller är med i gruppen, kan rösta **en gång**. Ingen annan får en röstbiljett (`poll_entry_rules`).
- En röst kan inte ändras eller tas bort, och en stängd omröstning kan inte öppnas igen. Att skapa och stänga loggas.
- Rösterna är anonyma och krypterade. Hur det fungerar står i [04-krypteringsarkitektur.md](04-krypteringsarkitektur.md#omröstningar).

## 7b. Listor (Fas 4)

| Vad | BAS | FÖRARE | KVÄLLSLISTA | SÄSONGSLISTA | MODERATOR | ADMIN | SUPERADMIN |
|---|---|---|---|---|---|---|---|
| Se kvällslistan (`evening.view`) | | | | | | ✓ | ✓ |
| Se säsongslistan (`season.view`) | | | | | | ✓ | ✓ |
| Se interna kvällsanteckningar (`evening.manage`) | | | | | | ✓ | ✓ |
| Skapa och ändra kvällar, säsonger och deltagare (`*.manage`) | | | | | | ✓ | ✓ |

Förarregistret är borttaget (migrering 0015). Bilen anges i stället vid anmälan till en tävling.

- **Ingen kan lägga till, ändra eller ta bort sig själv** på en lista. Det gäller även administratörer: en annan administratör måste göra det. Databasen stoppar det (CHECK `added_by <> user_id` och triggers), inte bara API:t.
- **Databasen vet vem som gör ändringen.** API:t sätter `tm.actor` i transaktionen. Saknas den, eller stämmer den inte med `added_by`/`updated_by`, stoppas ändringen. Avsändaren måste ha hanteringsbehörigheten.
- Bara aktiva, fysiskt verifierade personer kan stå på en lista. Förare på en kväll måste ha rollen FÖRARE.
- Det finns inga routes för att anmäla sig, ansöka eller begära plats. Alla skrivande routes kräver en `*.manage`-behörighet (testat).
- **Fältkryptering:** kvällarnas interna anteckningar krypteras med AES-256-GCM innan de sparas. Nyckeln finns utanför databasen. Revisionsloggen sparar bara *vilka* fält som ändrades, aldrig värdena.
- Listor kan inte raderas (trigger och saknad DELETE-rätt). Deltagare kan tas bort; det loggas.
- Säsongens historik visas ur revisionsloggen, som inte kan ändras.

### Race hub

Förarlista, Kvällslista och Säsongslista finns för att tala om **var racet är**. Förarna får beskedet först, publiken strax efter.

- **Förvalda platser.** Administratörer (`race.manage`) lägger in platser med namn (t.ex. GKN), en Google Maps-länk och adressen, ifall länken inte fungerar. Bara `https`-länkar till Google Maps godtas, både i webben och i API:t. Namn, länk och adress krypteras i databasen.
- **Släpp med ett klick.** En plats släpps *för förare och publik direkt*, *för enbart förare*, *förare först och publiken om 5 eller 10 minuter*, eller *förare först och publiken om egna minuter* (1–240). Förarlista visar platsen direkt. Kvällslista och Säsongslista visar den när tiden har gått, eller tidigare med *Släpp till publiken nu*.
- **En ny plats ersätter den förra.** Ni kan släppa en ny plats när som helst under natten. Bara den senaste gäller och visas.
- **Enbart förare.** Platsen visas bara i Förarlista. Publiken får den aldrig och ser inte ens att en ny plats har släppts: Kvällslista och Säsongslista visar fortfarande den förra publika platsen, utan nedräkning, och ingen notis går till publiken. Valet kan inte ändras i efterhand (`race_releases.drivers_only`, triggern `race_release_drivers_only_immutable`), och *Släpp till publiken nu* nekas. Bara från race hubben, aldrig från en tävling.
- **Aktuell plats.** Platsen som gäller visas överst i kanalen med etiketten AKTUELL PLATS, en pulserande punkt och ett sken, så att den inte kan tas för en vanlig infobanderoll.
- **Nedräkning för publiken.** Så fort förarna har fått platsen ser publiken *Platsutskick kommer om 5 min* med en nedräkning, men inte platsen. Medan de väntar visas inte heller den förra platsen, eftersom den inte längre gäller.
- **Servern avgör vem som ser vad.** `GET /race/releases?list=` kräver läsrätt till kanalen. Publiken får aldrig se en plats innan den är släppt till dem, bara när den kommer. Ett utskick är en kopia av platsen, så en senare ändring av platsen ändrar inte det som redan gått ut. Utskick kan inte ändras, skjutas upp eller raderas (trigger). Utskick visas i 24 timmar.
- Administratörer kan också skriva vanliga meddelanden i Förarlista, Kvällslista och Säsongslista. Förare och publik kan bara läsa där. Moderatorer har ingen åtkomst till de tre kanalerna eller till Intern information; de modererar de allmänna kanalerna.
- Revisionsloggen sparar vem som släppte vilken plats och med vilken fördröjning, aldrig adressen eller länken.

### KVÄLLSLISTA går ut efter 24 timmar

- Databasen sätter slutet själv när rollen ges: exakt 24 timmar efter tilldelningen. Ingen kan ge en längre kvällsbiljett eller ändra tiden i efterhand.
- En utgången roll slutar gälla direkt (`effective_roles` filtrerar bort den), även om jobbet som tar bort den inte har hunnit köra. Jobbet körs var 20:e sekund, tar bort rollen med orsaken `utgangen` och synkar chattrummen. Varje borttagning loggas.
- Databasen tillåter bara att systemet tar bort en roll utan administratör om rollens tid faktiskt har gått ut.
- SÄSONGSLISTA har inget slutdatum och tas bort av en administratör.

### Wipe

Om någon obehörig har tagit sig in i en kanal kan **bara superadmin** wipea den, under *Kanaler och wipe* i adminpanelen eller med den röda knappen i kanalen. Administratörer och moderatorer kan inte. API:t kräver både behörigheten `channel.wipe` och rollen SUPERADMIN, så den kan inte heller ges som ett individuellt undantag.

- **Tre steg:** 1) bekräfta att man förstår vad som händer, 2) skriv kanalens namn exakt, 3) ange en ny kod från tvåstegsappen (eller en återställningskod). API:t kontrollerar namnet och koden igen. Tvåstegsverifiering måste vara påslagen. Högst fem försök per minut.
- **En kanal som styrs av roller** (t.ex. Förarlista, Kvällslista, Moderatorchatt): rollerna som ger läsrätt tas bort från alla utom administratörer. Personerna förlorar rollen helt, även andra kanaler som rollen ger, och tas bort ur chattrummet direkt. Varje borttagning loggas för sig.
- **En kanal som alla verifierade kan läsa:** BAS kan inte tas bort, så kanalen stängs i stället för alla utom administratörer tills en administratör öppnar den igen.
- Individuella undantag till kanalen tas också bort. Administratörers och superadmins roller rörs aldrig, och den som wipear kan inte påverka sig själv.
- Wipen loggas (`kanal.wipe`) med kanal, roller, antal borttagna roller och antal personer som påverkades.

## 8. Säkerhetstester som skrivs (krav för godkänd fas)

Varje test körs mot det riktiga API:t och den riktiga databasen.

1. En BAS-användare som anropar varje admin-endpoint får `403`. Testet loopar över **alla** registrerade routes, inte en handplockad lista.
2. En BAS-användare som skickar `roles`, `permissions`, `verification` eller `isAdmin` i sin egen profiluppdatering: fälten avvisas (strikt schema, `additionalProperties: false`) och ingenting ändras.
3. En BAS-användare som anropar `POST /admin/users/{egetId}/roles` med en stulen eller förfalskad CSRF-token eller session får `403`.
4. En administratör som försöker tilldela sig själv en roll får `403` från API:t. Ett direkt SQL-försök stoppas av CHECK-constrainten.
5. En administratör som försöker tilldela ADMINISTRATÖR får `403`.
6. Att tilldela FÖRARE till en ej verifierad användare stoppas av API:t och av triggern.
7. När verifieringen återkallas förlorar användaren åtkomst till förarkanaler och listor direkt i nästa anrop.
8. Att ta bort KVÄLLSLISTA lämnar SÄSONGSLISTA och FÖRARE orörda.
9. **Anti-ansökningstest:** Route-registret, OpenAPI-specifikationen och de svenska översättningssträngarna söks igenom efter mönster som `apply`, `request-role`, `ansök` och `begär behörighet`. Ett fynd gör att CI fallerar.
10. Revisionsloggen: `UPDATE` och `DELETE` som applikationsrollen misslyckas, och hashkedjan valideras.
11. En inbjudningslänk kan inte ge någon annan roll än BAS, inte ens om parametrar läggs till.

## Pushnotiser

Servern räknar alltid fram vem som får en notis, ur samma behörigheter som styr vad var och en ser. Appen bestämmer ingenting.

| Händelse | Vem får notisen | När |
|---|---|---|
| Plats i race hubben | De som läser Förarlista (förare och administratörer) | När den släpps |
| | De som läser Kvällslista eller Säsongslista och inte redan fått den | När publiken får se den |
| Plats i en tävling | Betalda förare och administratörer | När den släpps |
| | Publiken, bara om **Skicka även till publiken** är ikryssad och tävlingen inte är avslutad | När publiken får se den |
| POLIS-larm | Alla som läser någon av kanalerna larmet går till, utom den som larmade | Direkt |
| Betalning godkänd eller nekad | Föraren det gäller | Direkt |
| Lottning, tävlingen avslutad | Betalda förare i tävlingen | Direkt |
| Meddelande i en kanal | De som får läsa kanalen, utom den som skrev | Högst en notis per person och rum var 30:e sekund |
| Direktmeddelande, grupp | De som är med i samtalet, utom den som skrev | Samma |

- En notis säger aldrig var en plats är, och aldrig vad någon skrev. Bara att något har hänt, och vem som skrev.
- Kontot måste vara aktivt och verifierat, och inloggningen som prenumerationen hör till måste gälla. Loggar man ut slutar enheten få notiser.
- Var och en väljer själv vilka sorters notiser hen vill ha (Inställningar → Notiser). Det kan bara begränsa, aldrig ge fler notiser än behörigheterna tillåter.
