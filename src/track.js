// Körs av GitHub Actions (cron-job.org startar workflowet, och Uppdatera-knappen på sidan).
// 1. Läser och dekrypterar datan  2. avgör om det är dags att hämta (40 min, kvot, knapp)
// 3. hämtar varje spelares profil från Arenyze  4. slår ihop matchhistoriken  5. krypterar och sparar.
import { readFileSync, writeFileSync, existsSync, appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { encrypt, decrypt } from './crypto.js';
import { createProvider } from './provider.js';
import { emptyState, mergePlayer, playerId } from './history.js';
import { rollQuota, decide } from './schedule.js';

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

/**
 * En körning, utan filer och miljövariabler (så att den går att testa).
 * Returnerar { state, fetched, reason, calls }.
 */
export async function runOnce({ state, players, provider, now, force = false, opts = {}, pauseMs = 0, log = () => {} }) {
  const next = structuredClone(state?.v === 2 ? state : emptyState());
  next.quota = rollQuota(next.quota, now, { limit: opts.limit ?? 3000, players: players.length, timeZone: opts.timeZone });
  const d = decide({ quota: next.quota, lastFetch: next.lastFetch, now, force, players: players.length, opts });
  next.interval = d.interval ?? next.interval;
  if (!d.run) return { state: next, fetched: false, reason: d.reason, calls: 0 };

  let calls = 0;
  let ok = 0;
  const ids = new Set();
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    const id = playerId(p);
    ids.add(id);
    calls++;
    try {
      const res = await provider.getProfile(p);
      const merged = mergePlayer(next.players[id], { ...res, now, nick: p.nick });
      log(`Spelare ${i + 1} av ${players.length}: ${merged.newMatches} nya rankade matcher, ${merged.matches.length} sparade.`);
      delete merged.newMatches;
      next.players[id] = merged;
      ok++;
    } catch (err) {
      // Inga namn i loggen: repot är publikt.
      log(`Spelare ${i + 1} av ${players.length}: kunde inte hämtas (${err.response?.status ?? err.message?.slice(0, 80)}).`);
      if (next.players[id]) next.players[id].nick = p.nick;
    }
    if (pauseMs && i < players.length - 1) await new Promise((r) => setTimeout(r, pauseMs));
  }
  // Spelare som tagits bort från whitelisten visas inte längre.
  for (const id of Object.keys(next.players)) if (!ids.has(id)) delete next.players[id];
  next.order = players.map(playerId);

  next.quota.used += calls;
  next.quota.dayUsed += calls;
  if (ok > 0) next.lastFetch = now;
  return { state: next, fetched: ok > 0, reason: d.reason, calls };
}

function setOutput(name, value) {
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

async function main() {
  const missing = ['SITE_PASSWORD', 'PLAYERS'].filter((k) => !env[k]);
  if (!env.R6_API_KEY && !env.R6_MOCK_FILE) missing.push('R6_API_KEY');
  if (missing.length) {
    console.log(`Inte konfigurerad än, saknar: ${missing.join(', ')}. Lägg in dem under Settings → Secrets and variables → Actions.`);
    setOutput('changed', 'false');
    return;
  }
  const password = env.SITE_PASSWORD;
  const players = parsePlayers(env.PLAYERS);
  const now = env.NOW || new Date().toISOString();
  const force = env.FORCE === 'true';
  const allowedBoards = env.BOARDS ? env.BOARDS.split(',').map((b) => b.trim()).filter(Boolean) : null;

  let state = emptyState();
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
  if (state.v !== 2) console.log('Gammalt dataformat: börjar om med matchhistorik från Arenyze.');
  const before = JSON.stringify(state);

  const provider = createProvider({ apiKey: env.R6_API_KEY, allowedBoards, mockFile: env.R6_MOCK_FILE });
  const { state: next, fetched, reason, calls } = await runOnce({
    state,
    players,
    provider,
    now,
    force,
    pauseMs: env.R6_MOCK_FILE ? 0 : 1500,
    log: (m) => console.log(m),
    opts: {
      interval: Number(env.INTERVAL_MINUTES) || 40,
      limit: Number(env.MONTHLY_LIMIT) || 3000,
      activeHours: env.ACTIVE_HOURS || '16-2',
      timeZone: env.TIMEZONE || 'Europe/Stockholm',
    },
  });

  // Uppdatera-knappen behöver en GitHub-token för att starta workflowet. Den sparas krypterad i datan,
  // så bara den som har lösenordet kan använda den.
  if (env.DISPATCH_TOKEN) next.dispatch = { token: env.DISPATCH_TOKEN, repo: env.GITHUB_REPOSITORY || null, workflow: 'tracker.yml', ref: env.GITHUB_REF_NAME || 'main' };
  else delete next.dispatch;

  const q = next.quota;
  console.log(`${fetched ? 'Hämtade' : 'Hämtade inte'} (${reason}). ${calls} anrop nu, ${q.used} av ${q.limit} den här månaden, ${q.dayUsed} av ${q.dayBudget} i dag. Takt: var ${next.interval} min.`);

  // Hoppades hämtningen över ändras bara räknarna för dygnet; spara dem inte i onödan.
  if (!fetched && JSON.stringify({ ...next, quota: null, interval: null }) === JSON.stringify({ ...state, quota: null, interval: null })) {
    setOutput('changed', 'false');
    return;
  }
  if (JSON.stringify(next) === before) {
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
