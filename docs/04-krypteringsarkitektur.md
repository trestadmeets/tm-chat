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
  2. Matrix-enheter och access-token raderas via Synapse Admin API.
  3. Användaren tas bort ur alla rum.

  Övriga medlemmars klienter roterar då Megolm-nycklarna, så att nya meddelanden inte kan läsas med de gamla nycklarna.

## 6. Grupper, kanaler och nyckelrotation

- Megolm-sessionen roteras automatiskt: när någon lämnar rummet eller tas bort, när en enhet tas bort, och efter ett visst antal meddelanden eller en viss tid. Standardvärdet är 100 meddelanden eller 7 dagar. Vi sätter 100 meddelanden eller 1 vecka för DM och 500 meddelanden eller 1 vecka för större kanaler.
- När en roll tilldelas bjuder backend in användaren till rätt rum. När en roll tas bort sparkas användaren ut. Megolm-rotationen sköts av klienterna.
- Rum skapas med kryptering påslagen (`m.room.encryption`). Krypteringen kan inte stängas av i efterhand.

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
- Synapse Admin API nås bara internt (ej exponerat via Caddy).
- All användning av Admin API loggas i revisionsloggen.
- Klienten varnar tydligt vid nya medlemmar och overifierade enheter.

## 9. Begränsningar med E2EE som du måste känna till

1. **Förlorad återställningsnyckel + alla enheter förlorade = historiken är borta.** Varken administratör eller support kan återställa den. Kontot och rollerna finns kvar, men gamla meddelanden går inte att läsa. Detta är priset för riktig E2EE.
2. **Nya medlemmar ser normalt inte tidigare historik** i krypterade kanaler. Nycklarna delades med de enheter som fanns när meddelandena skickades. Lösning: fäst viktig information och lägg den i "Intern information", eller låt klienten dela historiknycklar vid inbjudan (MSC3061, experimentellt i Matrix). **Detta är ett beslut för dig, se nedan.**
3. **Moderering:** Moderatorer kan bara läsa meddelanden i rum där de själva är medlemmar. Vid rapport från ett DM skickar den som rapporterar en kopia av innehållet. Megolm saknar kryptografiskt bevis ("message franking") för att kopian är äkta. Moderatorn måste därför ta hänsyn till sammanhanget.
4. **Servern kan inte söka i meddelanden.** Sökning i innehåll sker lokalt i varje enhets krypterade index och omfattar bara det enheten har dekrypterat.
5. **Push-notiser innehåller inget innehåll.** Notisen visar till exempel "Nytt meddelande i #Förarchatt". Innehållet kan dekrypteras i service workern på enheter som stöder det.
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
