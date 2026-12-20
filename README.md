# R6 Friendtracker

Matchhistorik för ett gäng som spelar Rainbow Six Siege tillsammans. Varje spelare på whitelisten får en egen flik med sina matcher, och fliken **Laget** sammanställer de matcher där minst två av er spelade ihop.

All data krypteras innan den sparas. Repot och hemsidan kan därför vara publika, men bara den som har lösenordet kan se statistiken.

## Hemsidan
- **Laget:** vinstprocent, lagmatcher, form, svit, spelartabell (matcher, V–F, ±RP, K/D), rekord (största RP-lyft, bästa +/−, bästa duo) och lagets matchhistorik. Varje match går att fälla ut och visar RP efter, ±RP och K/D per spelare.
- **En flik per spelare** (`#spelare-<namn>`): RP nu, ranked V–F och K/D för säsongen, vinstprocent senaste 20, RP-graf, alla rankade matcher (med vilka i gänget som var med) och pass i övriga lägen.
- **Uppdatera-knappen** hämtar direkt från Arenyze. Det tar 1–2 minuter, sedan uppdateras sidan av sig själv.

## Så funkar det
1. Trackern startas av cron-job.org var 10:e minut, men hämtar bara **var 40:e minut** under speltid (eller direkt med Uppdatera-knappen).
2. Den hämtar varje spelares profil från **Arenyze** (r6-data.js). Profilen innehåller de senaste ~20 **rankade matcherna** med tid och RP efter varje match.
3. Matcherna slås ihop med de som redan sparats, så historiken växer över tid. Missar trackern en hämtning kommer matcherna med nästa gång.
4. RP-förändringen ger resultatet (plus = vinst, minus = förlust). **K/D per match** finns när exakt en ny rankad match har tillkommit sedan förra hämtningen.
5. **Övriga lägen** (unranked, quick match) finns inte per match hos Arenyze. Där sparas skillnaden mellan två hämtningar som ett pass, t.ex. "2 V – 1 F, 15/9".
6. Hemsidan räknar en **lagmatch** när minst två på whitelisten har en rankad match som slutade inom 4 minuter med samma resultat.
7. Allt krypteras med AES-256-GCM (nyckel från lösenordet via PBKDF2) och sparas i `docs/data.enc.json`. Sidan dekrypterar i webbläsaren.

### Kvoten
Arenyzes gratisplan ger 3 000 anrop i månaden, och varje hämtning kostar ett anrop per spelare. Trackern håller själv koll:
- 10 % sparas till Uppdatera-knappen.
- Resten delas jämnt på månadens återstående dagar. Räcker dagens del inte till var 40:e minut under hela speltiden glesas hämtningarna ut (med 7 spelare blir det ungefär var 50:e minut 16–02).
- Rankade matcher går ändå inte förlorade, eftersom de senaste ~20 alltid kommer med.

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
Skapa ett jobb som **var 10:e minut** gör:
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
| `INTERVAL_MINUTES` | `40` | Hur ofta trackern hämtar, som tätast. |
| `ACTIVE_HOURS` | `16-2` | När trackern hämtar av sig själv. `0-24` = dygnet runt, flera intervall med komma: `12-14,18-2`. Uppdatera-knappen fungerar alltid. |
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
