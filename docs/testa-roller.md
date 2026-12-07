# Testa alla roller

Testmiljön har ett konto för varje roll. Du loggar in som vilket konto som helst med ett klick, utan lösenord eller tvåstegskod, och byter konto med fliken med kontots namn i högerkanten.

Snabbinloggningen finns bara i testmiljön. API:t startar inte med den påslagen om `NODE_ENV` inte är `development` eller om adressen är https. I produktion finns den alltså inte. Den ändrar inga roller: du blir inloggad som kontot precis som det är, och servern kontrollerar allt annat som vanligt.

## Starta

### Med Docker (enklast)

Du behöver Docker Desktop. Kör från projektmappen:

```bash
docker compose -f infra/docker-compose.demo.yml up --build
```

Första bygget tar några minuter. Öppna sedan <http://localhost:8080> och välj ett konto under **Testkonton**.

Börja om från noll (raderar allt i demon):

```bash
docker compose -f infra/docker-compose.demo.yml down -v
```

Demon är bara åtkomlig från din egen dator. Lösenorden i filen gäller bara demon.

### Med utvecklingsmiljön

Följ [installation.md](installation.md) och sätt `DEV_SNABBINLOGGNING=på` i `.env`. Kör `pnpm dev:reset` för att skapa testkontona, och öppna <http://localhost:3000>.

## Kontona

Alla har lösenordet `utveckling-1234` om du vill logga in på vanligt sätt.

| Konto | Alias | Roll | Ska se |
|---|---|---|---|
| `nils` | Nyfiken | Inte verifierad | Bara väntevyn med sin QR-kod. Ingenting annat. |
| `maja` | Kurvan | Väntar på fysisk verifiering | Bara väntevyn. |
| `johan` | Avgasröret | BAS (verifierad, inga roller) | De allmänna kanalerna och direktmeddelanden. |
| `kalle` | Startljuset | KVÄLLSLISTA | Som BAS, plus kanalen Kvällslista. |
| `stina` | Säsongaren | SÄSONGSLISTA | Som BAS, plus kanalen Säsongslista. |
| `sara` | Gatlyktan | FÖRARE, KVÄLLSLISTA | Förarlista, Intern information, tävlingar, Kvällslista. |
| `erik` | Nattugglan | FÖRARE, KVÄLLSLISTA, SÄSONGSLISTA | Som Sara, plus Säsongslista. |
| `ali` | Bromsljuset | MODERATOR | Allmänna kanaler och Moderatorchatt. Inga infokanaler. |
| `chef` | Varvräknaren | ADMINISTRATÖR | Allt utom wipe, plus adminpanelen. |
| `admin` | Utvecklingsadmin | SUPERADMIN | Allt, även wipe. |

## Saker att prova

### Alla

- [ ] Logga in som `nils` och `maja`. Du ska bara se väntevyn, ingen kanallista och ingen meny.
- [ ] Logga in som `johan`. Du ska se de allmänna kanalerna men inte Förarlista, Kvällslista, Säsongslista eller adminpanelen.
- [ ] Som `johan`, `erik` och `ali`: det ska inte finnas något sätt att skapa en grupp eller kanal. Direktmeddelanden kan alla starta.

### Krypterad chatt

- [ ] Första gången ett konto öppnar en kanal skapar det en återställningsnyckel. Spara den om du vill kunna logga in på samma konto i en annan webbläsare.
- [ ] Skriv i Bilbyggen som `johan`, byt till `sara` och läs. Meddelanden som skrevs innan ett konto gick med i kanalen syns inte för det kontot. Ett konto går med första gången det loggar in.
- [ ] Byter du tillbaka till ett konto i samma webbläsare minns den enheten. I en annan webbläsare frågar den efter återställningsnyckeln. Har du inte nyckeln väljer du **Jag har inte tillgång till någon av dem**, anger lösenordet `utveckling-1234` och klickar **Börja om**. Kontot får då en ny nyckel, och äldre meddelanden går inte längre att läsa för det.

### Race hub

Logga in som `chef` i ett vanligt fönster och som `kalle` i ett privat fönster (eller en annan webbläsare), så ser du båda samtidigt.

- [ ] `chef`: Adminpanelen → Race hub. Tre platser finns redan (GKN, Hamnen, Industriområdet). Lägg till en egen med en Google Maps-länk.
- [ ] Klicka på en plats och välj **10 min**. `kalle` ska i Kvällslista se "Platsutskick kommer om 10 min" och en nedräkning. `erik` och `sara` ska se platsen direkt i Förarlista.
- [ ] Klicka **Släpp till publiken nu** i historiken. `kalle` ska få platsen direkt.
- [ ] Släpp en ny plats. Den ersätter den förra överallt.
- [ ] `chef` kan också skriva vanliga meddelanden i Förarlista, Kvällslista och Säsongslista. Förare och publik kan bara läsa där.

### Roller (som `chef` eller `admin`)

- [ ] Adminpanelen → Användare → `johan`. Ge honom KVÄLLSLISTA. Under rollen ska det stå när den tas bort automatiskt (24 timmar). Byt till `johan`: Kvällslista har dykt upp.
- [ ] Ta bort rollen igen och se att kanalen försvinner för `johan` direkt.
- [ ] Verifiera `maja` under Verifieringar. Byt till `maja`: hon ser nu de allmänna kanalerna.
- [ ] Revisionsloggen visar varje rolländring och verifiering. Ingenting där kan ändras eller tas bort.
- [ ] Ingen kan ändra sina egna roller. Prova som `chef` på ditt eget konto.

### Moderator (`ali`)

- [ ] `ali` kan ta bort andras meddelanden och fästa meddelanden i de allmänna kanalerna.
- [ ] `ali` ser inte Förarlista, Intern information, Kvällslista eller Säsongslista, och kan inte wipea.

### Wipe (bara `admin`)

Snabbinloggningen hoppar över tvåstegsverifieringen, men wipe kräver alltid en ny kod. Slå därför på tvåstegsverifiering för `admin` först under Inställningar → Säkerhet, med en autentiseringsapp i telefonen.

- [ ] `chef` och `ali` ska inte se **Kanaler och wipe** eller någon wipe-knapp.
- [ ] Som `admin`: wipea Kvällslista. Det tar tre steg: bocka i, skriv kanalens namn och ange koden. Byt till `kalle`: kanalen är borta och rollen KVÄLLSLISTA är borttagen. Administratörer behåller sin åtkomst.
- [ ] Wipea en allmän kanal, t.ex. Köp och sälj. Den stängs för alla utom administratörer tills du klickar **Öppna igen**.
