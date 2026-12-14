# R6 Friendtracker

Samlad Rainbow Six Siege-statistik för ett gäng som spelar tillsammans. En match räknas när **minst två på whitelisten** har spelat den tillsammans, oavsett om ni är 2, 3, 4 eller 5. Soloomgångar räknas aldrig in.

All data krypteras innan den sparas. Repot och hemsidan kan därför vara publika, men bara den som har lösenordet kan se statistiken.

## Hemsidan
- **Laget:** vinstprocent, spelartabell med K/D, rekord, form och full matchhistorik. Varje match går att fälla ut och visar kills, deaths, K/D, +/− och RP-förändring för alla.
- **En flik per spelare:** K/D, kills per match, RP nu, en graf över RP över tid, K/D per match och spelarens egna matcher. Varje flik har en egen länk, t.ex. `…/#spelare-kalle`.
- Filtrera på säsong och spelläge.

## Så funkar det

1. Trackern körs var 15:e minut. GitHubs eget schema är opålitligt, så en extern tjänst (t.ex. cron-job.org) startar workflowet via GitHubs API. Se *Starta trackern var 15:e minut* nedan.
2. Skriptet hämtar allas statistik **direkt från Ubisoft** i ett enda anrop, med ett eget Ubisoft-konto för trackern. Sessionen sparas krypterad mellan körningarna (i Actions-cachen, inte i repot), så trackern loggar bara in när den gått ut. Spelarnas Ubisoft-ID slås upp en gång och sparas krypterat.
   - *Reserv:* utan Ubisoft-konto används Arenyze (`R6_API_KEY`). Det fungerar dåligt eftersom Arenyze cachar profilerna i flera timmar.
   - Byts datakälla sätter trackern en ny startpunkt, så att gammal data inte blandas med ny.
3. Det jämför med förra ögonblicksbilden och ser vilka som har spelat nya matcher.
4. Det väntar sedan en körning till (cirka 15 min) så att Ubisoft hinner uppdatera alla som var med. Har något fortfarande ändrats väntar det igen, men högst 3 körningar.
5. De som har exakt samma resultat (lika många vinster, förluster och avbrutna matcher i samma spelläge) räknas som en grupp som spelade ihop. Varje grupp med minst 2 spelare blir en match på sidan, med bara de spelare som var med. Den som spelade ensam räknas inte.
6. Allt krypteras med AES-256-GCM (nyckel från ditt lösenord via PBKDF2) och sparas i `docs/data.enc.json`.
7. Hemsidan (`docs/index.html`) laddar filen och dekrypterar den i webbläsaren när man skriver lösenordet.

## Kom igång

### 1. Skapa ett Ubisoft-konto för trackern
Skapa ett **nytt** Ubisoft-konto på account.ubisoft.com som bara trackern använder, inte ditt vanliga konto.
- Det behöver inte äga spelet. Det räcker att kontot finns.
- **Stäng av tvåstegsverifiering** för just det kontot, annars kan trackern inte logga in.
- Logga in en gång själv i webbläsaren och godkänn eventuella villkor, så att kontot är "färdigt".

### 2. Skapa repot
Skapa ett nytt **publikt** repo på GitHub och ladda upp alla filer i den här mappen. Ett publikt repo ger obegränsade Actions-minuter, och inget känsligt syns eftersom datan är krypterad.

### 3. Lägg in secrets
Gå till **Settings → Secrets and variables → Actions → New repository secret** och lägg till:

| Namn | Värde |
|---|---|
| `UBI_EMAIL` | E-posten till trackerns Ubisoft-konto |
| `UBI_PASSWORD` | Lösenordet till trackerns Ubisoft-konto |
| `SITE_PASSWORD` | Lösenordet till hemsidan. Använd minst 12 tecken, gärna en hel mening, t.ex. `tunnel-tor äter rälsen till frukost` |
| `PLAYERS` | Whitelisten, se nedan |

**Format för `PLAYERS`**, enkelt (smeknamn:Ubisoftnamn, separerade med komma):
```
Kalle:KalleR6, Olle:OlleTheGreat, Sara:SaraSniper, Ali:AliRush, Moa:MoaMain
```
eller som JSON om någon spelar på konsol (`uplay` = PC, `psn`, `xbl`):
```json
[{"nick":"Kalle","ubisoft":"KalleR6","platform":"uplay"},
 {"nick":"Olle","ubisoft":"OlleTheGreat","platform":"psn"}]
```

### 4. Starta trackern var 15:e minut
Skapa en fine-grained token på GitHub (Settings → Developer settings → Personal access tokens) med åtkomst till bara det här repot och **Actions: Read and write**. Skapa sedan ett jobb på cron-job.org som var 15:e minut gör:
- `POST https://api.github.com/repos/<användare>/<repo>/actions/workflows/tracker.yml/dispatches`
- Headers: `Authorization: Bearer <token>`, `Accept: application/vnd.github+json`, `Content-Type: application/json`
- Body: `{"ref":"main"}` (svaret ska vara 204)

### 5. Slå på GitHub Pages
**Settings → Pages → Build and deployment → Source: GitHub Actions**.

### 6. Kör första gången
**Actions → Tracker → Run workflow**. Första körningen sätter bara en baslinje. Därefter räknas allt ni spelar tillsammans.

Sidan hamnar på `https://<ditt-användarnamn>.github.io/<repo-namn>/`.

## Valfria inställningar
Lägg dem under **Settings → Secrets and variables → Actions → Variables**:

| Namn | Exempel | Vad |
|---|---|---|
| `BOARDS` | `ranked,standard` | Bara räkna vissa spellägen. Tomt betyder alla. |
| `GRACE_RUNS` | `3` | Hur många körningar skriptet som mest väntar innan matchen avgörs. |
| `MIN_PLAYERS` | `2` | Minsta antal från whitelisten som måste ha spelat ihop för att matchen ska räknas. |
| `ACTIVE_HOURS` | `0-24` | När trackern letar efter nya matcher. `16-2` = 16:00–02:00, `0-24` = dygnet runt, flera intervall med komma: `12-14,18-2`. (Med Arenyze är standard `16-2`.) |
| `UBI_APP_ID` | | Byt bara om Ubisoft-inloggningen slutar fungera och någon tipsar om ett nytt Ubi-AppId. |
| `TIMEZONE` | `Europe/Stockholm` | Tidszonen för `ACTIVE_HOURS`. |

## Bra att veta
- **Ny säsong:** Ubisoft nollställer säsongsstatistiken. Trackern märker det, sätter en ny baslinje och behåller allt ni redan samlat.
- **Byta lösenord:** den gamla filen går inte att läsa med det nya lösenordet. Ta bort `docs/data.enc.json` och börja om, eller be Claude om ett litet skript som krypterar om filen.
- **Ändra whitelisten:** ändra `PLAYERS`. Trackern sätter då en ny baslinje, och statistiken som redan finns ligger kvar.
- **Spelar ni utanför speltiderna** upptäcks matchen nästa gång någon av er spelar inom tiderna. Ändra `ACTIVE_HOURS` om era tider inte stämmer.
- **Två matcher i rad** kan ibland slås ihop till en rad på sidan, eftersom trackern bara kollar var 15:e minut. Statistiken blir ändå rätt.
- **Paus i schemat:** GitHub kan pausa schemalagda workflows i repon som inte haft någon aktivitet på 60 dagar. Har ni inte spelat på länge kan du slå på det igen under Actions.
- **Kom ihåg-rutan** på sidan sparar lösenordet i webbläsaren. Använd den bara på egna enheter.

## Testa lokalt
```bash
npm install
npm test
```

Ett fanprojekt, inte kopplat till Ubisoft.
