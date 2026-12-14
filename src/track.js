// Körs av GitHub Actions var 15:e minut.
// 1. Läser och dekrypterar förra tillståndet  2. hämtar statistik (Ubisoft direkt, eller Arenyze sparsamt)
// 3. kör matchlogiken  4. krypterar och sparar bara om något ändrats.
import { readFileSync, writeFileSync, existsSync, appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { encrypt, decrypt } from './crypto.js';
import { createProvider } from './provider.js';
import { createUbisoftProvider, UbisoftError } from './provider-ubisoft.js';
import { emptyState } from './detect.js';
import { runOnce } from './poll.js';

const env = process.env;
const DATA_FILE = env.DATA_FILE || 'docs/data.enc.json';
const SESSION_FILE = env.SESSION_FILE || '.ubi-session.enc.json';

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
  const useUbisoft = !!(env.UBI_EMAIL && env.UBI_PASSWORD);
  // Innan secrets är inlagda: avsluta lugnt i stället för att misslyckas varje körning.
  const missing = ['SITE_PASSWORD', 'PLAYERS'].filter((k) => !env[k]);
  if (!useUbisoft && !env.R6_API_KEY && !env.R6_MOCK_FILE) missing.push('UBI_EMAIL och UBI_PASSWORD');
  if (missing.length) {
    console.log(`Inte konfigurerad än, saknar: ${missing.join(', ')}. Lägg in dem under Settings → Secrets and variables → Actions.`);
    setOutput('changed', 'false');
    return;
  }
  const password = env.SITE_PASSWORD;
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
  const before = JSON.stringify(state);

  // Byter vi datakälla är den gamla startpunkten inte jämförbar: börja om från nu (statistiken behålls).
  const source = useUbisoft ? 'ubisoft' : 'arenyze';
  if (state.source !== source) {
    if (state.source || Object.keys(state.baseline ?? {}).length) console.log(`Ny datakälla (${source}): sätter en ny startpunkt.`);
    state = { ...state, baseline: {}, pending: null, source };
  }

  // Välj datakälla: Ubisoft direkt om kontot finns, annars Arenyze.
  let provider;
  let ubiCache = null;
  if (useUbisoft) {
    let session = null;
    if (existsSync(SESSION_FILE)) {
      try { session = decrypt(JSON.parse(readFileSync(SESSION_FILE, 'utf8')), password); } catch { session = null; }
    }
    ubiCache = { session, profileIds: { ...(state.ubiIds ?? {}) } };
    provider = createUbisoftProvider({
      email: env.UBI_EMAIL,
      password: env.UBI_PASSWORD,
      appId: env.UBI_APP_ID || null,
      allowedBoards,
      cache: ubiCache,
      log: (m) => console.log(m),
    });
    console.log('Datakälla: Ubisoft direkt.');
  } else {
    provider = createProvider({ apiKey: env.R6_API_KEY, allowedBoards, mockFile: env.R6_MOCK_FILE });
    console.log('Datakälla: Arenyze.');
  }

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
        // Ubisoft har ingen kvot, så då letar vi dygnet runt om inget annat är valt.
        activeHours: env.ACTIVE_HOURS || (useUbisoft ? '0-24' : '16-2'),
        timeZone: env.TIMEZONE || 'Europe/Stockholm',
        intervalMinutes: 15,
      },
    });
  } catch (err) {
    const msg = players.reduce((m, p) => m.split(p.ubisoft).join('<spelare>'), String(err.message));
    saveSession(ubiCache, password);
    // Fel inloggning eller tvåstegsverifiering löser sig inte av sig själv: låt körningen bli röd.
    if (err instanceof UbisoftError && (err.status === 401 || err.status === 409)) throw new Error(msg);
    // Tillfälligt fel: hoppa över den här körningen utan att röra datan.
    console.warn(`Kunde inte hämta statistik: ${msg}. Försöker igen nästa körning.`);
    setOutput('changed', 'false');
    return;
  }
  saveSession(ubiCache, password);

  const { state: next, event, calls } = result;
  if (ubiCache) next.ubiIds = ubiCache.profileIds; // profil-ID:n sparas krypterat, så de slås upp en gång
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

// Ubisoft-sessionen sparas krypterat mellan körningar (via Actions-cache, inte i repot),
// så att trackern inte loggar in var 15:e minut.
function saveSession(ubiCache, password) {
  if (!ubiCache?.session) return;
  writeFileSync(SESSION_FILE, JSON.stringify(encrypt(ubiCache.session, password)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
