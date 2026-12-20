# R6 Friendtracker

Matchhistorik för ett gäng som spelar Rainbow Six Siege tillsammans. Varje spelare på whitelisten får en egen flik med sina matcher, och fliken **Laget** sammanställer de matcher där minst två av er spelade ihop.

All data krypteras innan den sparas. Repot och hemsidan kan därför vara publika, men bara den som har lösenordet kan se statistiken.

## Hemsidan
- **Laget:** lagets rank (snittet av allas RP) med en graf över tid, spelarna sorterade efter rank, vinstprocent, lagmatcher, form, svit, spelartabell (matcher, V–F, ±RP, K/D), rekord (största RP-lyft, bästa +/−, bästa duo) och lagets matchhistorik. Varje match går att fälla ut och visar RP efter, ±RP och K/D per spelare.
- **En flik per spelare** (`#spelare-<namn>`): RP-graf med färgade rankband (t.ex. Silver 1, Guld 5), RP nu, ranked V–F och K/D för säsongen, vinstprocent senaste 20, RP-graf, alla rankade matcher (med vilka i gänget som var med) och pass i övriga lägen.
- **Uppdatera-knappen** hämtar direkt från Arenyze. Det tar 1–2 minuter, sedan uppdateras sidan av sig själv.

## Så funkar det
1. cron-job.org startar workflowet var 10:e minut. Trackern **kollar var 20:e minut mellan 18 och 03** (för tidiga körningar avslutas direkt utan API-anrop).
2. Varje kontroll hämtar **tre spelare** från Arenyze: Gustav och Jonte alltid, plus en tredje som byts varje gång (i tur och ordning).
3. **Har någon av de tre spelat** (ny rankad match eller ändrad statistik) hämtas alla andra direkt. Har ingen spelat sparas ingenting.
4. Profilen innehåller de senaste ~20 **rankade matcherna** med tid och RP efter matchen. De slås ihop med de som redan sparats, så historiken växer. Matcher spelade utanför 18–03 kommer med vid nästa kontroll.
5. RP-förändringen ger resultatet (plus = vinst, minus = förlust).
6. **K/D per match** räknas ur skillnaden i säsongens kills/deaths sedan förra hämtningen, för varje spelare för sig:
   - en ny match: exakt K/D.
   - flera nya matcher (t.ex. 3 spelade före 18): kills och deaths delas jämnt mellan dem. Det är en **gissning** och visas med ≈ och etiketten *fördelad ÷3* på sidan.
7. **Övriga lägen** (unranked, quick match) finns inte per match. De sparas som pass mellan två kontroller.
8. Hemsidan bygger en **simulerad lagmatchhistorik**: slutade minst två av er en rankad match inom 4 minuter med samma resultat är det en lagmatch. Lag-K/D räknas på alla lagmatcher, och det står hur många värden som är fördelade.
9. Uppdatera-knappen hämtar alla direkt, när som helst.
10. Allt krypteras med AES-256-GCM (nyckel från lösenordet via PBKDF2) och sparas i `docs/data.enc.json`. Kvoträknaren sparas i Actions-cachen (inga namn), så datafilen committas bara när något nytt hänt.

### Kvoten
Arenyzes gratisplan ger 3 000 anrop i månaden (ett per spelare och hämtning). Med 7 spelare och ~3 matcher per dag blir det ungefär 27 kontroller × 3 anrop × 30 dagar ≈ 2 430, plus ~4 extra anrop per upptäckt match ≈ 360, totalt **≈ 2 800 i månaden**. 5 % av kvoten sparas till knappen och resten delas jämnt per dag; är dagens del slut pausas schemat till nästa dag.

## Kom igång

### 1. Secrets
**Settings → Secrets and variables → Actions → New repository secret**:

| Namn | Värde |
|---|---|
| `R6_API_KEY` | API-nyckel från r6.arenyze.com |
| `SITE_PASSWORD` | Lösenordet till hemsidan. Minst 12 tecken, gärna en hel mening |
| `PLAYERS` | Whitelisten, se nedan |
| `DISPATCH_TOKEN` | Token för Uppdatera-knappen, se steg 2 |

**Format för `PLAYERS`** (smeknamn:Ubisoftnamn, separerade med komma):
```
Kalle:KalleR6, Olle:OlleTheGreat, Sara:SaraSniper
```
eller som JSON om någon spelar på konsol (`uplay` = PC, `psn`, `xbl`):
```json
[{"nick":"Kalle","ubisoft":"KalleR6","platform":"uplay"},
 {"nick":"Olle","ubisoft":"OlleTheGreat","platform":"psn"}]
```

### 2. Token för schemat och Uppdatera-knappen
Skapa en fine-grained token på GitHub (Settings → Developer settings → Personal access tokens) med åtkomst till **bara det här repot** och behörigheterna **Actions: Read and write** och **Contents: Read-only**.
- Lägg den som secret `DISPATCH_TOKEN`. Den sparas krypterad i datafilen, så sidan kan starta en hämtning. Alla som har sidans lösenord kan alltså starta workflowet, men inte ändra koden.
- Samma token kan användas av cron-job.org.

### 3. cron-job.org
Skapa ett jobb som **var 10:e minut** gör (då träffar kontrollerna var 20:e minut):
- `POST https://api.github.com/repos/<användare>/<repo>/actions/workflows/tracker.yml/dispatches`
- Headers: `Authorization: Bearer <token>`, `Accept: application/vnd.github+json`, `Content-Type: application/json`
- Body: `{"ref":"main"}` (svaret ska vara 204)

Körningar som kommer för tidigt avslutas direkt utan att använda kvoten.

### 4. GitHub Pages
**Settings → Pages → Build and deployment → Source: GitHub Actions**.

## Valfria inställningar
**Settings → Secrets and variables → Actions → Variables**:

| Namn | Standard | Vad |
|---|---|---|
| `INTERVAL_MINUTES` | `20` | Hur ofta trackern kollar. |
| `ACTIVE_HOURS` | `18-3` | När trackern kollar av sig själv. `0-24` = dygnet runt, flera intervall med komma: `12-14,18-2`. Uppdatera-knappen fungerar alltid. |
| `ALWAYS_CHECK` | `Gustav,Jonte` | Smeknamn (eller Ubisoftnamn) som kollas varje gång. |
| `EXTRA_CHECKS` | `1` | Hur många av de övriga som kollas varje gång, i tur och ordning. |
| `MONTHLY_LIMIT` | `3000` | Anrop per månad i din Arenyze-plan. |
| `BOARDS` | alla | Bara vissa spellägen, t.ex. `ranked,standard`. |
| `TIMEZONE` | `Europe/Stockholm` | Tidszonen för `ACTIVE_HOURS`. |

## Bra att veta
- **Arenyze cachar** profilerna. Ibland dyker en match upp först vid nästa hämtning.
- **Ny säsong:** RP-hopp större än 150 mellan två matcher räknas inte som vinst/förlust.
- **Ändra whitelisten:** ändra `PLAYERS`. Den som tas bort försvinner från sidan.
- **Byta lösenord:** ta bort `docs/data.enc.json` och börja om (rankade matcher hämtas in igen, de senaste ~20 per spelare).
- **Kom ihåg-rutan** sparar lösenordet i webbläsaren. Använd den bara på egna enheter.

## Testa lokalt
```bash
npm install
npm test
```

Ett fanprojekt, inte kopplat till Ubisoft.
