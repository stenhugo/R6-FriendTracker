// Körs av GitHub Actions var 15:e minut.
// 1. Läser och dekrypterar förra tillståndet  2. hämtar statistik sparsamt (se poll.js)
// 3. kör matchlogiken  4. krypterar och sparar bara om något ändrats.
import { readFileSync, writeFileSync, existsSync, appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { encrypt, decrypt } from './crypto.js';
import { createProvider } from './provider.js';
import { emptyState } from './detect.js';
import { runOnce } from './poll.js';

const env = process.env;
const DATA_FILE = env.DATA_FILE || 'docs/data.enc.json';

export function parsePlayers(raw) {
  if (!raw || !raw.trim()) throw new Error('PLAYERS saknas. Lägg whitelisten som GitHub Secret (se README).');
  const text = raw.trim();
  let list;
  if (text.startsWith('[')) {
    list = JSON.parse(text);
  } else {
    // Enkelt format: "Smeknamn:UbisoftNamn" separerade med komma eller ny rad.
    list = text.split(/[\n,]+/).map((x) => x.trim()).filter(Boolean).map((item) => {
      const [a, b] = item.split(':').map((x) => x.trim());
      return b ? { nick: a, ubisoft: b } : { ubisoft: a };
    });
  }
  list = list.map((p) => ({ ubisoft: p.ubisoft, platform: p.platform || 'uplay', nick: p.nick || p.ubisoft }));
  if (list.some((p) => !p.ubisoft)) throw new Error('Varje spelare i PLAYERS måste ha ett "ubisoft"-namn.');
  return list;
}

function setOutput(name, value) {
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

async function main() {
  // Innan secrets är inlagda: avsluta lugnt i stället för att misslyckas varje körning.
  const missing = ['R6_API_KEY', 'SITE_PASSWORD', 'PLAYERS'].filter((k) => !env[k] && !(k === 'R6_API_KEY' && env.R6_MOCK_FILE));
  if (missing.length) {
    console.log(`Inte konfigurerad än, saknar: ${missing.join(', ')}. Lägg in dem under Settings → Secrets and variables → Actions.`);
    setOutput('changed', 'false');
    return;
  }
  const password = env.SITE_PASSWORD;
  if (!password) throw new Error('SITE_PASSWORD saknas.');
  if (password.length < 12) console.warn('Varning: lösenordet är kort. Använd minst 12 tecken, gärna en hel mening.');

  const players = parsePlayers(env.PLAYERS);
  const now = env.NOW || new Date().toISOString();
  const allowedBoards = env.BOARDS ? env.BOARDS.split(',').map((b) => b.trim()).filter(Boolean) : null;

  let state = emptyState(now);
  if (existsSync(DATA_FILE)) {
    const file = JSON.parse(readFileSync(DATA_FILE, 'utf8'));
    if (file.data) {
      try {
        state = decrypt(file, password);
      } catch {
        throw new Error('Kunde inte dekryptera datafilen. Har SITE_PASSWORD ändrats? Ta bort docs/data.enc.json för att börja om.');
      }
    }
  }

  const provider = createProvider({ apiKey: env.R6_API_KEY, allowedBoards, mockFile: env.R6_MOCK_FILE });
  const before = JSON.stringify(state);
  let result;
  try {
    result = await runOnce({
      state,
      players,
      provider,
      now,
      pauseMs: env.R6_MOCK_FILE ? 0 : 1500,
      log: (m) => console.log(m),
      opts: {
        graceRuns: Number(env.GRACE_RUNS) || 3,
        minPlayers: Number(env.MIN_PLAYERS) || 2,
        activeHours: env.ACTIVE_HOURS || '16-2',
        timeZone: env.TIMEZONE || 'Europe/Stockholm',
        intervalMinutes: 15,
      },
    });
  } catch (err) {
    // Tillfälligt fel hos API:t: hoppa över den här körningen utan att röra datan.
    const msg = players.reduce((m, p) => m.split(p.ubisoft).join('<spelare>'), String(err.message));
    console.warn(`Kunde inte hämta statistik: ${msg}. Försöker igen nästa körning.`);
    setOutput('changed', 'false');
    return;
  }
  const { state: next, event, calls } = result;
  console.log(`Händelse: ${event} (${calls} API-anrop)`);

  if (JSON.stringify(next) === before) {
    console.log('Ingen förändring, inget sparas.');
    setOutput('changed', 'false');
    return;
  }
  writeFileSync(DATA_FILE, JSON.stringify(encrypt(next, password)) + '\n');
  console.log(`Sparade ${DATA_FILE}.`);
  setOutput('changed', 'true');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
