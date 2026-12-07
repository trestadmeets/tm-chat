# Trestad Meets – beta

Betan är en version att prova på, inte att lansera. Den finns i två former. Båda körs med Docker.

| | Demo på din egen dator | Riktig server |
|---|---|---|
| Till för | Klicka runt som alla roller | Prova med riktiga konton på en egen domän |
| Adress | <http://localhost:8080> | `https://din-domän` |
| Konton | Färdiga testkonton, inloggning med ett klick | Riktiga konton, första superadmin skapas med ett kommando |
| Kräver | Docker Desktop | En server med Docker, en domän och portarna 80 och 443 |

## Demo på din egen dator

1. Installera [Docker Desktop](https://www.docker.com/products/docker-desktop/) och starta det.
2. Ladda ner betan (zip-filen under **Assets** på release-sidan) och packa upp den.
3. Öppna en terminal i den uppackade mappen och kör:
   ```bash
   docker compose -f infra/docker-compose.demo.yml up --build
   ```
   Första gången tar det 5–10 minuter. Det är klart när loggen slutar rulla.
4. Öppna <http://localhost:8080> och välj ett konto under **Testkonton**. Vilket konto som har vilken roll, och vad du kan prova, står i [testa-roller.md](testa-roller.md).

Stoppa med `Ctrl+C`. Börja om från noll (raderar allt i demon):

```bash
docker compose -f infra/docker-compose.demo.yml down -v
```

Har du kört en äldre demo måste du köra `down -v` först, eftersom databasen har ändrats.

Demon nås bara från din egen dator. Lösenorden och nycklarna i filen är bara till för demon. Pushnotiser fungerar i Chrome på datorn, men inte på en telefon, eftersom telefonen inte når `localhost`.

## Riktig server

Följ **Produktion** i [installation.md](installation.md): server, domän, `.env` med egna hemligheter, VAPID-nycklar för notiser och den första superadmin. Den versionen har ingen snabbinloggning och kräver https.

## Skydd mot att innehållet förs ut

I appen går det inte att markera eller kopiera text, ladda ner bilder, högerklicka eller skriva ut. När appen inte är i förgrunden visas en svart ruta, och en svag vattenstämpel med personens alias ligger över allt. En webbapp kan däremot inte stoppa telefonens egen skärmdump. Vattenstämpeln visar vem en läckt bild kommer från.

## Känt i betan

- Docker-uppsättningen för en riktig server har inte körts på en riktig server ännu. Rapportera allt som krånglar.
- Pushnotiser är inte provade på riktiga telefoner ännu. På iPhone krävs iOS 16.4 och att appen läggs på hemskärmen.
- Säkerhetskopior är inte automatiska. Ta dem för hand (se installation.md) om du lägger in något du vill behålla.
- Verifiering av andra användare i chatten finns inte ännu. Bara egna enheter verifieras.
- Ingen extern säkerhetsgranskning är gjord.
