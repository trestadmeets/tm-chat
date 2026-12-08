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

### Två konton samtidigt

Inloggningen gäller hela webbläsaren, så två flikar är alltid samma konto. Vill du se två konton bredvid varandra, till exempel en förare och crew, öppnar du ett **privat fönster** (Ctrl+Shift+N i Chrome och Edge) eller en annan webbläsare. Logga in som en person i det vanliga fönstret och som en annan i det privata.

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
- [ ] Som `johan`, `erik` och `ali`: det ska inte finnas något sätt att skapa en grupp eller kanal. Direktmeddelanden kan alla starta, men mottagaren måste godkänna dem.

### Skapa ett nytt konto

- [ ] Logga ut (eller öppna ett privat fönster) och klicka **Skapa konto** under inloggningen. Ingen inbjudan behövs.
- [ ] Det nya kontot ser bara väntevyn med sin QR-kod, precis som `nils`.
- [ ] Som `chef`: Adminpanelen → Verifieringar. Det nya kontot står under Ej verifierade. Verifiera det, så ser det de allmänna kanalerna.

### Krypterad chatt

- [ ] Första gången ett konto öppnar en kanal skapar det en återställningsnyckel. Spara den om du vill kunna logga in på samma konto i en annan webbläsare.
- [ ] Skriv i Bilbyggen som `johan`, byt till `sara` och läs. Meddelanden som skrevs innan ett konto gick med i kanalen syns inte för det kontot. Ett konto går med första gången det loggar in.
- [ ] Byter du tillbaka till ett konto i samma webbläsare minns den enheten. I en annan webbläsare frågar den efter återställningsnyckeln. Har du inte nyckeln väljer du **Jag har inte tillgång till någon av dem**, anger lösenordet `utveckling-1234` och klickar **Börja om**. Kontot får då en ny nyckel, och äldre meddelanden går inte längre att läsa för det.

### Direktmeddelanden och förfrågningar

Använd två fönster (se ovan), till exempel `erik` och `stina`.

- [ ] Som `erik`: skriv till Säsongaren. Har `stina` aldrig öppnat chatten står det att hon inte har aktiverat krypterad chatt än, och meddelandet väntar hos Erik med en klocka. Det kan inte skickas än, eftersom hon inte skulle kunna läsa det.
- [ ] Som `stina`: under Meddelanden finns **Förfrågningar (1)**. Öppna den och skapa återställningsnyckeln. Eriks meddelande kommer fram så länge Erik har appen öppen.
- [ ] Stina kan läsa men inte skriva förrän hon har valt. **Godkänn**: samtalet fortsätter och Eriks första meddelande finns kvar. **Avböj**: samtalet försvinner för båda.
- [ ] Erik ser inte om Stina har läst förfrågan.

### Tävling och betalning med QR-kod

Du behöver två fönster: `chef` (crew) i det ena och `erik` (förare) i det andra.

- [ ] `chef`: Adminpanelen → Tävlingar. Skapa en tävling och öppna anmälan.
- [ ] `erik`: Tävlingar → anmäl dig. Du får en QR-kod och en nedräkning.
- [ ] Under QR-koden finns **Visa koden som text**. Klicka **Kopiera**.
- [ ] `chef`: Adminpanelen → Tävlingar → **Skanna betalning**. Kameran behövs inte: klistra in koden under **Eller klistra in koden** och klicka **Sök upp**. Godkänn betalningen.
- [ ] `erik` ser direkt att platsen är betald, och potten ökar.

### Tävlingens infokanal

Varje tävling har en egen kanal under **TÄVLINGAR** i chatten, med samma namn som tävlingen. Bara administratörer skriver där.

- [ ] När `chef` har godkänt Eriks betalning finns knappen **Tävlingens infokanal** på tävlingssidan hos `erik`, och kanalen syns i hans kanallista.
- [ ] `chef` skriver i kanalen. `erik` läser, men kan inte skriva.
- [ ] `sara` (förare utan betald plats) och `kalle` (publik) ser inte kanalen.
- [ ] `chef`: Adminpanelen → Tävlingar → tävlingen → **Ändra**. Det finns ingen ruta för förarna. Kryssa i **Skicka även till publiken**: nu ser `kalle` och `stina` den. `sara` ser den aldrig. Kryssa ur igen så försvinner den för publiken.
- [ ] Sätt tävlingen till **Avslutad**. Nu ser varken `erik` eller publiken kanalen. `chef` ser den kvar med historiken, och `erik` har fortfarande rollen FÖRARE.
- [ ] `ali` (moderator) ser aldrig tävlingskanalerna.

### Platser i tävlingen

- [ ] `chef`: Adminpanelen → Tävlingar → tävlingen. Under **Platsutskick** klickar du **Ny plats**. De sparade platserna visas, och **Lägg till en ny plats** skapar en ny.
- [ ] Välj en plats. Rutan säger vilka som får den. Är publiken inte ikryssad står det **Släpp i tävlingskanalen**, och platsen går bara till tävlingens kanal.
- [ ] `erik` (betald) ser platsen överst i tävlingens kanal direkt. Den syns aldrig i Förarlista, och `sara` ser den inte.
- [ ] Med **Skicka även till publiken** ser `kalle` och `stina` den i tävlingens kanal och i Kvällslista/Säsongslista, efter fördröjningen du valde eller direkt med **Skicka nu**.

### Appen på hemskärmen, kom ihåg mig och notiser

- [ ] Logga in på en mobil (eller med mobilvy i webbläsaren). En ruta visar hur man lägger appen på hemskärmen. iPhone eller Android är förvalt efter telefonen, och du kan byta. Stegen ändras efter valet.
- [ ] **Inte nu** stänger rutan; den kommer tillbaka nästa inloggning. **Visa inte igen** stänger den för gott på enheten. På en dator visas den inte.
- [ ] Logga in utan **Kom ihåg mig** och stäng webbläsaren: du är utloggad. Med **Kom ihåg mig** är du inloggad i 30 dagar efter senaste besöket. Samma ruta finns när man skapar konto.
- [ ] På Android (Chrome) eller iPhone (appen på hemskärmen, iOS 16.4+): Inställningar → **Notiser** → **Slå på notiser**, och **Skicka en testnotis**. Tryck på notisen: appen öppnas.
- [ ] Som `erik` med notiser på: `chef` släpper en plats med fördröjning. `erik` får en notis direkt, `kalle` först när den släpps till publiken. Notisen säger aldrig var.
- [ ] En tävlingsplats utan publiken ikryssad: bara betalda förare får notis, inte `sara` eller `kalle`.
- [ ] Stäng av **Nya platser** under Notiser: nästa plats ger ingen notis. Logga ut: enheten får inga fler notiser.

### Skydd mot kopiering, nedladdning och skärmdumpar

- [ ] Försök markera text i chatten eller en kanal: det går inte. Ctrl+C, högerklick och långt tryck på mobilen ger ingenting.
- [ ] Öppna en bild i chatten: det finns ingen knapp för att ladda ner, och den kan inte dras ut eller sparas med långt tryck.
- [ ] Skriv ut sidan (Ctrl+P): sidan är tom.
- [ ] Byt till ett annat fönster eller en annan app: Trestad Meets blir en svart ruta. Tryck på Print Screen på en dator: skärmen blir svart en stund.
- [ ] Ett svagt mönster med ditt alias och dagens datum syns över allt.
- [ ] Det du själv skriver i fälten går att markera, kopiera och klistra in som vanligt.

### Aktuell plats och enbart förare

- [ ] `chef`: släpp GKN för förare och publik direkt. I Förarlista (`erik`) och Kvällslista (`kalle`) visas den överst som **AKTUELL PLATS** med en pulserande punkt och ett sken.
- [ ] `chef`: släpp Hamnen med **Släpp för enbart förare**. `erik` ser Hamnen med texten *Enbart förare*. `kalle` ser fortfarande GKN, ingen nedräkning och får ingen notis.
- [ ] I race hubbens historik står *Enbart förare* och det finns ingen knapp för att släppa den till publiken.

### Läckskydd för platser

- [ ] Som `erik`, skriv "Vi kör på GKN ikväll" i Fordonsfrågor. Meddelandet skickas inte, texten ligger kvar och en röd ruta förklarar varför. Det gäller alla platser i race hubben, även de som inte är släppta.
- [ ] Samma sak som `johan` (bara BAS, ser ingen plats) och med "g k n", "Hamnen" och "kajgatan 4".
- [ ] Samma sak med adressen ("Exempelvägen 1"), en kartlänk (Google Maps, Apple Kartor, Waze …) och koordinater ("57.7089, 11.9746").
- [ ] Samma sak i ett direktmeddelande och i en grupp.
- [ ] Vanliga meddelanden går fram som vanligt.
- [ ] `chef`: Revisionsloggen visar **Försökte dela en plats utanför infokanalerna (stoppat)** med vem och var, men aldrig texten.
- [ ] `chef` och `admin` stoppas inte: de kan skriva platsens namn, kartlänkar och koordinater i alla kanaler.

### POLIS-larm

- [ ] `erik`, `kalle` och `ali` har ingen **POLIS**-knapp.
- [ ] `chef`: öppna Förarlista (eller en tävlingskanal). Klicka **POLIS**. Rutan visar bilden och vilka kanaler som får den: Förarlista, Kvällslista, Säsongslista och de tävlingar som inte är avslutade. Inga allmänna kanaler.
- [ ] Klicka **Skicka POLIS-larm**. Varje kanal får en bock. `erik` ser bilden i Förarlista och tävlingskanalen, `kalle` i Kvällslista.
- [ ] Revisionsloggen visar **Skickade POLIS-larm till infokanalerna** och vilka kanaler.

### IP-adresser

- [ ] `admin` (superadmin): Revisionsloggen visar **Nät: …** under posterna. `chef` (administratör) ser inget nät.

På plats skannar crew förarens skärm med mobilens kamera. Inklistringen finns för när kameran inte fungerar. Den personliga QR-koden för verifiering (`maja`, `nils`) har också **Visa koden som text**.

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
