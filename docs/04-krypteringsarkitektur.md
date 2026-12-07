# Fas 1 – Krypteringsarkitektur (E2EE)

## 1. Val av protokoll

**Matrix Olm/Megolm, implementerat i vodozemac (Rust), används i webbläsaren via `matrix-sdk-crypto-wasm` och `matrix-js-sdk`.**

- vodozemac är granskat av Least Authority (2022) och är Matrix-ekosystemets officiella kryptobibliotek. Det gamla libolm är avvecklat och används inte.
- **Olm** (Double Ratchet, samma grundidé som Signal) används för krypterade kanaler mellan enskilda enheter och för att distribuera gruppnycklar.
- **Megolm** används för gruppkryptering i DM, gruppchattar och kanaler.
- Vi skriver **ingen** egen kryptografi. Vår kod anropar bara bibliotekets API.

## 2. Vad som krypteras, och vad som inte gör det

| Data | Skydd |
|---|---|
| Meddelandetext, svar, redigeringar, bilagor och bilder | **E2EE** (krypteras i avsändarens webbläsare) |
| Bilagor | Krypteras med AES-256-CTR i klienten. Nyckeln ligger i det krypterade meddelandet. Servern lagrar bara chiffertext. |
| Kvällslista, säsongslista, förarregister | **Inte E2EE.** Detta är administrativ data som servern måste kunna behörighetskontrollera, filtrera och söka i. Skyddas med TLS, behörighetskontroll och kryptering i vila. Känsliga fält (reg.nr, kontaktuppgifter, interna anteckningar) krypteras dessutom på fältnivå. |
| Race hub: platser (namn, Google Maps-länk, adress) | **Inte E2EE.** Servern måste kunna hålla inne platsen för publiken tills fördröjningen har gått, och visa den för publik som får rollen senare. Med E2EE skulle varje mottagare få nyckeln direkt, och fördröjningen skulle bli en fråga om förtroende för klienten. Platserna krypteras därför på fältnivå (AES-256-GCM) i databasen, lämnas bara ut efter behörighetskontroll och hamnar aldrig i revisionsloggen. En serveradministratör med tillgång till fältnyckeln kan läsa dem. |
| Metadata: vem som är med i vilket rum, tidpunkter, kanalnamn, beskrivning, avatar | Synligt för servern. Matrix krypterar inte rumstillstånd. |
| Relationsdata: vilket meddelande ett svar eller en reaktion gäller, och själva reaktionsemojin | Synligt för servern (`m.relates_to` krypteras inte i Matrix). |
| Lösenord | Argon2id-hash, lämnar aldrig klartext på servern |

Detta är en ärlig gräns: **E2EE skyddar innehåll, inte metadata.** Eftersom servern drivs av Trestad Meets själva bedöms det som acceptabelt. Det ska ändå dokumenteras för användarna.

## 3. Nyckelhantering

```
Användarens identitet (korssignering)
 ├─ Master Signing Key (MSK)      ← identiteten
 ├─ Self-Signing Key (SSK)        ← signerar användarens egna enheter
 └─ User-Signing Key (USK)        ← signerar andra användare som man verifierat

Varje enhet (webbläsare/PWA)
 ├─ Curve25519 identitetsnyckel + Ed25519 signeringsnyckel
 ├─ Engångsnycklar (Olm)          ← laddas upp publikt, privata delar stannar lokalt
 └─ Megolm-sessioner per rum      ← lagras krypterat i IndexedDB

Säker lagring (SSSS) på servern
 └─ Privata korssigneringsnycklar + nyckel för meddelandebackup,
    krypterade med användarens återställningsnyckel/lösenfras (AES-256, nyckel härledd i klienten).
    Servern ser bara chiffertext.
```

- **Privata nycklar lämnar aldrig enheten i klartext.** Servern lagrar bara publika nycklar och krypterade backuper.
- **Återställningsnyckeln** visas en gång vid första inloggningen. Användaren ombeds spara den. Den kan även skyddas med en separat lösenfras (inte inloggningslösenordet).

## 4. Nya enheter

1. Användaren loggar in på den nya enheten (lösenord + 2FA).
2. Den nya enheten är **overifierad** och får inga nya rumsnycklar från andra användares klienter. Vi aktiverar regeln "skicka inte nycklar till enheter som inte är korssignerade".
3. Användaren verifierar enheten på ett av två sätt:
   - genom att skanna en QR-kod eller jämföra emoji (SAS) med en befintlig enhet, eller
   - genom att ange återställningsnyckeln.
4. Enheten korssigneras och kan hämta historik från den krypterade backupen.

## 5. Förlorad enhet och återkallning

- Användaren kan själv logga ut och ta bort en enhet under **Inställningar → Säkerhet → Enheter**.
- En administratör kan **återkalla alla sessioner och enheter** för en användare och inaktivera kontot, utan att läsa ett enda meddelande. Backend gör tre saker:
  1. Trestad-sessioner återkallas.
  2. Användarens Matrix-enheter och access-token raderas (via Application Service-API:t, inte Synapse Admin API, som inte används alls).
  3. Användaren tas bort ur alla rum.

  Övriga medlemmars klienter roterar då Megolm-nycklarna, så att nya meddelanden inte kan läsas med de gamla nycklarna.

## 6. Grupper, kanaler och nyckelrotation

- Megolm-sessionen roteras automatiskt: när någon lämnar rummet eller tas bort, när en enhet tas bort, och efter ett visst antal meddelanden eller en viss tid. Standardvärdet är 100 meddelanden eller 7 dagar. Vi sätter 100 meddelanden eller 1 vecka för DM och 500 meddelanden eller 1 vecka för större kanaler.
- När en roll tilldelas bjuder backend in användaren till rätt rum. När en roll tas bort sparkas användaren ut. Megolm-rotationen sköts av klienterna.
- Rum skapas med kryptering påslagen (`m.room.encryption`). Krypteringen kan inte stängas av i efterhand.
- **Direktmeddelanden till någon utan krypterad chatt.** Ett meddelande krypteras bara till de enheter som finns när det skickas, och bara till enheter som ägaren har verifierat. Har mottagaren ingen sådan enhet än (hen har aldrig öppnat chatten eller inte skapat sin återställningsnyckel) skulle meddelandet aldrig gå att läsa. Webbappen skickar det därför inte. Det sparas i stället i avsändarens webbläsare (`localStorage`, raderas vid utloggning) och skickas automatiskt när mottagaren har en verifierad enhet, så länge avsändaren har appen öppen. Filer kan inte skickas förrän dess. Det som väntar finns okrypterat i avsändarens webbläsare, som allt annat man själv har skrivit och läst där. Det lämnar aldrig enheten okrypterat.
- **Meddelanden som kom medan man var borta.** Kommer ett meddelande från någon vars identitet ännu inte är hämtad nekas det först, eftersom bara verifierade enheter litas på. Appen försöker igen när identiteten har hämtats, så meddelandet blir läsbart utan att sidan behöver laddas om.

## 7. Verifiering av kontakter

Användare kan verifiera varandra med emoji-jämförelse eller QR-kod. Verifierade kontakter får en markering. Om en kontakt får en ny overifierad enhet visas en varning. I DM kan användaren välja att bara skicka till verifierade enheter.

## 8. Hotmodell: vad en serveradministratör kan och inte kan

| En administratör med full serveråtkomst kan | En administratör kan inte |
|---|---|
| Se metadata: vem som skriver i vilket rum och när | Läsa befintliga meddelanden i E2EE-rum |
| Radera (redigera bort) meddelanden som chiffertext | Läsa meddelanden i DM där hen inte är deltagare |
| Ta bort användare, enheter och sessioner | Låsa upp en användares nyckelbackup |
| Tekniskt lägga till sig själv eller en ny enhet i ett rum. **Detta syns för alla deltagare** som en medlemshändelse eller en varning om overifierad enhet. Ingen tidigare historik följer med. | Dölja ett sådant ingrepp för deltagarna |

**Motåtgärder:**
- Trestad-backend erbjuder ingen funktion för att gå med i andras DM.
- Det finns inga administratörskonton i Synapse. `/_synapse/*` och federation nås inte utifrån.
- Klienten skickar bara nycklar till enheter som ägaren har korssignerat.
- Klienten varnar och stoppar skrivfältet när en medlems krypteringsidentitet byts, tills användaren bekräftat (se §11).
- Tjänstekontot ska aldrig ha någon krypteringsenhet. Får det en, stoppar klienten chatten helt (se §11).

## 9. Begränsningar med E2EE som du måste känna till

1. **Förlorad återställningsnyckel + alla enheter förlorade = historiken är borta.** Varken administratör eller support kan återställa den. Kontot och rollerna finns kvar, men gamla meddelanden går inte att läsa. Detta är priset för riktig E2EE.
2. **Nya medlemmar ser normalt inte tidigare historik** i krypterade kanaler. Nycklarna delades med de enheter som fanns när meddelandena skickades. Lösning: fäst viktig information och lägg den i "Intern information", eller låt klienten dela historiknycklar vid inbjudan (MSC3061, experimentellt i Matrix). **Detta är ett beslut för dig, se nedan.**
3. **Moderering:** Moderatorer kan bara läsa meddelanden i rum där de själva är medlemmar. Vid rapport från ett DM skickar den som rapporterar en kopia av innehållet. Megolm saknar kryptografiskt bevis ("message franking") för att kopian är äkta. Moderatorn måste därför ta hänsyn till sammanhanget.
4. **Servern kan inte söka i meddelanden.** Sökning i innehåll sker lokalt i varje enhets krypterade index och omfattar bara det enheten har dekrypterat.
5. **Push-notiser innehåller inget innehåll.** Notisen visar till exempel "Nytt meddelande i #Förarlista". Innehållet kan dekrypteras i service workern på enheter som stöder det.
6. **En användare som har fått en roll återkallad kan fortfarande ha gamla meddelanden** i sin egen enhet. Det går inte att radera data från någon annans enhet.
7. **Stora kanaler:** Megolm fungerar bra upp till några hundra medlemmar. Vid tusentals medlemmar blir nyckeldistribution och rotation långsammare.
8. **Säkerheten i webbläsaren beror på att koden som levereras är ärlig.** En komprometterad server kan i teorin leverera skadlig JavaScript. Motåtgärder: strikt CSP, Subresource Integrity och oföränderliga byggen. På sikt kan en installerad PWA eller en skrivbordsapp minska risken ytterligare.

## 10. Backup

| Vad | Hur |
|---|---|
| Meddelandenycklar | Krypterad server-side backup (Matrix key backup), låst med användarens återställningsnyckel |
| Trestad-databasen | Nattlig `pg_dump` + WAL-arkivering, krypterad med `age` innan den lämnar servern, lagrad i EU, retention 30 dagar |
| Synapse-databas och media | Samma metod. Innehållet är redan chiffertext. |
| Test | Återställningsövning varje kvartal (Fas 6 innehåller den första) |

## 11. Så är det byggt (Fas 3)

**Server**
- Synapse körs privat: ingen federation, ingen registrering, inga lösenord. Den enda inloggningen är en JWT som Trestad-API:t utfärdar (giltig i 60 sekunder) till en inloggad, aktiv användare.
- Matrix-id:t är `@tm-<Trestad-id>:<domän>` och ändras aldrig. Namn och bild hämtas från Trestad, inte från Matrix.
- Trestad-API:t styr rum och medlemskap via ett tjänstekonto (Application Service). En Synapse-modul (`infra/synapse/modules/trestad_rules.py`) ser till att **bara tjänstekontot** kan skapa rum, bjuda in, ändra behörighetsnivåer, kryptering, synlighet för historik och anslutningsregler. Ingen kan gå med i ett rum utan inbjudan.
- Vem som ska vara med i ett rum räknas ut i Trestads databas (`user_channel_access` för kanaler, `user_conversations` för DM och grupper). Ändras en roll, en verifiering eller en individuell behörighet, eller inaktiveras kontot, stäms rummen av direkt. Dessutom stäms allt av vid start och var tionde minut.
- Rum skapas med kryptering, endast inbjudan och historik synlig från att man gått med. Megolm-nyckeln byts efter 500 meddelanden eller en vecka, och alltid när någon lämnar.

**Klient**
- matrix-js-sdk med rust-kryptot (vodozemac). Nycklarna lagras i webbläsarens IndexedDB och raderas vid utloggning.
- Första gången skapas korssigneringsnycklar, en återställningsnyckel och en krypterad säkerhetskopia av meddelandenycklarna.
- En ny enhet verifieras med återställningsnyckeln, med en QR-kod eller med emoji-jämförelse mot en redan verifierad enhet. QR-koden visas på den ena enheten och skannas med kameran på den andra; den som visar koden bekräftar sedan att det var den egna enheten som skannade. Fungerar inte kameran går det att jämföra symboler i stället. Efter verifieringen hämtas nyckeln till säkerhetskopian och äldre meddelanden låses upp.
- "Börja om" (ny identitet utan återställningsnyckel) kräver Trestad-lösenordet och går via API:t, som loggar händelsen. Äldre meddelanden blir oläsbara.
- Enheter listas under Inställningar → Säkerhet. Att logga ut en annan enhet kräver lösenordet.

**Kvarvarande risk: den som kontrollerar servern.** Tjänstekontots nyckel ger tekniskt sett möjlighet att agera som vilken användare som helst gentemot Synapse. Det används bara för medlemskap och rumsinställningar, men en angripare med full serveråtkomst skulle kunna:
1. *Lägga till en enhet för en användare.* Andra klienter skickar inga nycklar till den, eftersom den inte är korssignerad.
2. *Byta en användares krypteringsidentitet.* Alla som chattar med personen får en varning och måste bekräfta innan de kan skriva igen. Ingen äldre historik följer med.
3. *Ge tjänstekontot en enhet.* Klienten stoppar då chatten helt med ett larm.

Inget av detta kan göras i det tysta, och inget av det ger tillgång till meddelanden som redan skickats.

**Tester**
- `apps/api/test/matrix.test.ts` kör mot en riktig Synapse: rum och behörigheter, att den som inte är verifierad inte får någon chatt alls och att verifierade utan roller bara når allmänna kanaler, att rollbyten och inaktivering slår igenom direkt, att förfalskade JWT och försök att gå runt API:t stoppas, DM och grupper.
- `e2e/` innehåller webbläsartester med flera samtidiga användare och enheter. De kontrollerar bland annat direkt i Synapses databas att ingen klartext finns där.

**Bilagor**
- Filen krypteras i webbläsaren med en ny AES-256-CTR-nyckel per fil (Matrix-standarden v2). Nyckel, IV och SHA-256 skickas i det krypterade meddelandet; mottagaren kontrollerar hashen innan filen visas.
- Servern får bara chiffertext: varken filnamn eller filtyp skickas vid uppladdningen (lagras som `application/octet-stream` utan namn).
- Bilder (JPEG, PNG, WebP) ritas om i webbläsaren innan de krypteras. Då försvinner EXIF, GPS-position, kameramodell och datum – annars kan en bild avslöja var någon är trots alias. Stora bilder skalas ner till högst 2560 px. GIF skickas som de är.
- Bara JPEG, PNG, WebP och GIF visas direkt i chatten. Allt annat (t.ex. SVG eller HTML) kan bara laddas ner och får ingen filtyp i webbläsaren. Okrypterade bilagor visas inte alls.
- Dekrypterade filer finns bara i minnet medan chatten är öppen och rensas vid utloggning. Högst 50 MB per fil.
- Tas ett meddelande med bilaga bort ligger chiffertexten kvar på servern tills media rensas, men utan nyckeln går den inte att läsa.

**Fästa meddelanden och @omnämnanden**
- Vilka meddelanden som är fästa ligger i rummets tillstånd `m.room.pinned_events`. Där finns bara händelse-id; texten dekrypteras hos var och en. Servern vet alltså *att* något är fäst men inte vad det står.
- Vem som får fästa styrs av rummets behörighetsnivåer i Synapse: moderatorer och administratörer i kanaler, ägaren i grupper. Klienten visar bara knappen för dem, men det är servern som avgör (testat i `matrix.test.ts`).
- Ett @omnämnande skrivs som `@Alias` och de omnämndas Matrix-id läggs i `m.mentions`. Båda ligger i det krypterade innehållet. Förslagen hämtas från rummets deltagare och visar bara alias.
- Administratörer kan pinga @alla (`m.mentions.room`) och roller (`se.trestad.roles`), också det i det krypterade innehållet. Eftersom servern inte kan läsa innehållet kontrolleras pingen hos mottagaren mot API:ts intygande om vem som har behörigheten `mention.everyone`. Olästa pingar räknas i appen, inte av servern.

**Sökning**
- Servern kan inte söka i krypterade meddelanden, och ska inte kunna det. Sökningen sker i webbläsaren bland de meddelanden som redan är dekrypterade i minnet. "Sök längre bakåt" hämtar och dekrypterar äldre historik (bara den som användaren har rätt att läsa).
- Inget sökindex sparas på disk, och sökorden skickas aldrig till servern.

**Gruppbild:** en symbol och en färg som lagras i Trestads databas. Ett foto skulle ligga okrypterat i rummets tillstånd och kunna avslöja vilka som är med, så foton används inte.

<a id="omröstningar"></a>
**Omröstningar** (bara administratörer skapar dem)
- Frågan, alternativen och en slumpad **röstnyckel** (AES-256) skickas som ett vanligt krypterat chattmeddelande. API:t får bara veta i vilken kanal omröstningen finns, hur många alternativ den har och när den stänger.
- Varje omröstning har ett eget RSA-nyckelpar på servern (privata delen krypterad med fältnyckeln). Den som får rösta hämtar en röstbiljett, inloggad, och får den **blindsignerad** (Chaum, RSA-FDH): servern signerar utan att se biljetten. Databasen tillåter en biljett per person.
- Valet krypteras med röstnyckeln (AES-GCM, biljettens fingeravtryck som AAD) och skickas **utan cookie** tillsammans med biljett och signatur, efter en slumpad paus på 1–8 sekunder. Servern ser att biljetten är äkta och oanvänd, men inte vems den är. Rösterna sparas utan användare och utan tidsstämpel.
- Valet måste bekräftas innan rösten skickas ("Rösta på X? Rösten kan inte ändras efteråt."), så ett felklick räcker inte.
- Alla som kan läsa kanalen hämtar de krypterade rösterna och räknar själva. Resultatet visas när man har röstat, eller när omröstningen är stängd.
- Klienten visar bara en omröstning om meddelandet kommer från den som skapade den på servern.
- **Begränsningar:** servern vet *vem som har röstat* (vem som hämtat en biljett), men inte vad. En serveradministratör som i realtid jämför tidpunkten för biljett och röst kan ibland gissa (därför pausen, men i ett litet rum med få väljare hjälper den mindre). Den som kan läsa kanalen kan räkna rösterna under tiden; resultatet döljs bara i appen tills man har röstat.

**Inte klart än:** verifiering av andra användare (bara egna enheter verifieras i dag).

