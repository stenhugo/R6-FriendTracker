# R6 Friendtracker

Samlad Rainbow Six Siege-statistik för ett gäng som spelar tillsammans. En match räknas när **minst två på whitelisten** har spelat den tillsammans, oavsett om ni är 2, 3, 4 eller 5. Soloomgångar räknas aldrig in.

All data krypteras innan den sparas. Repot och hemsidan kan därför vara publika, men bara den som har lösenordet kan se statistiken.

## Hemsidan
- **Laget:** vinstprocent, spelartabell med K/D, rekord, form och full matchhistorik. Varje match går att fälla ut och visar kills, deaths, K/D, +/− och RP-förändring för alla.
- **En flik per spelare:** K/D, kills per match, RP nu, en graf över RP över tid, K/D per match och spelarens egna matcher. Varje flik har en egen länk, t.ex. `…/#spelare-kalle`.
- Filtrera på säsong och spelläge.

## Så funkar det

1. GitHub Actions kör `src/track.js` var 15:e minut.
2. Skriptet hämtar statistik via [r6-data.js](https://www.npmjs.com/package/r6-data.js) (r6.arenyze.com), sparsamt för att hålla sig inom gratiskvoten:
   - **Utanför speltiderna** (standard 16:00–02:00) görs inga anrop alls.
   - **Under speltiderna** kollas en spelare per körning, en ny i tur och ordning. Har den spelaren spelat hämtas alla fem.
   - **Medan en match avgörs** hämtas alla varje körning, även efter speltid, tills den är klar.
   - Det blir ungefär 1 700 anrop i månaden. Gratisplanen tillåter 3 000.
3. Det jämför med förra ögonblicksbilden och ser vilka som har spelat nya matcher.
4. Det väntar sedan en körning till (cirka 15 min) så att Ubisoft hinner uppdatera alla som var med. Har något fortfarande ändrats väntar det igen, men högst 3 körningar.
5. De som har exakt samma resultat (lika många vinster, förluster och avbrutna matcher i samma spelläge) räknas som en grupp som spelade ihop. Varje grupp med minst 2 spelare blir en match på sidan, med bara de spelare som var med. Den som spelade ensam räknas inte.
6. Allt krypteras med AES-256-GCM (nyckel från ditt lösenord via PBKDF2) och sparas i `docs/data.enc.json`.
7. Hemsidan (`docs/index.html`) laddar filen och dekrypterar den i webbläsaren när man skriver lösenordet.

## Kom igång

### 1. Skaffa en API-nyckel
Registrera dig på **https://r6.arenyze.com** och skapa en API-nyckel. Den är gratis, och du behöver ingen Ubisoft-inloggning.

### 2. Skapa repot
Skapa ett nytt **publikt** repo på GitHub och ladda upp alla filer i den här mappen. Ett publikt repo ger obegränsade Actions-minuter, och inget känsligt syns eftersom datan är krypterad.

### 3. Lägg in secrets
Gå till **Settings → Secrets and variables → Actions → New repository secret** och lägg till:

| Namn | Värde |
|---|---|
| `R6_API_KEY` | Nyckeln från r6.arenyze.com |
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

### 4. Slå på GitHub Pages
**Settings → Pages → Build and deployment → Source: GitHub Actions**.

### 5. Kör första gången
**Actions → Tracker → Run workflow**. Första körningen sätter bara en baslinje. Därefter räknas allt ni spelar tillsammans.

Sidan hamnar på `https://<ditt-användarnamn>.github.io/<repo-namn>/`.

## Valfria inställningar
Lägg dem under **Settings → Secrets and variables → Actions → Variables**:

| Namn | Exempel | Vad |
|---|---|---|
| `BOARDS` | `ranked,standard` | Bara räkna vissa spellägen. Tomt betyder alla. |
| `GRACE_RUNS` | `3` | Hur många körningar skriptet som mest väntar innan matchen avgörs. |
| `MIN_PLAYERS` | `2` | Minsta antal från whitelisten som måste ha spelat ihop för att matchen ska räknas. |
| `ACTIVE_HOURS` | `16-2` | När trackern letar efter nya matcher. `16-2` = 16:00–02:00, `0-24` = dygnet runt, flera intervall med komma: `12-14,18-2`. |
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
