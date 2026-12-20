// Körs av GitHub Actions (cron-job.org startar workflowet, och Uppdatera-knappen på sidan).
// 1. Läser och dekrypterar datan  2. avgör om det är dags att hämta (40 min, kvot, knapp)
// 3. hämtar varje spelares profil från Arenyze  4. slår ihop matchhistoriken  5. krypterar och sparar.
import { readFileSync, writeFileSync, existsSync, appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { encrypt, decrypt } from './crypto.js';
import { createProvider } from './provider.js';
import { emptyState, mergePlayer, playerId, hasNew } from './history.js';
import { rollQuota, decide, pickProbes } from './schedule.js';

const env = process.env;
const DATA_FILE = env.DATA_FILE || 'docs/data.enc.json';
// Kvoträknare och när varje spelare senast kollades. Sparas i Actions-cachen, inte i repot,
// så att datafilen bara committas när det finns något nytt.
const CACHE_FILE = env.CACHE_FILE || '.tracker-cache.json';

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

// Cachen ska inte innehålla namn, så spelarna nycklas med en kort hash.
const cacheKey = (id) => createHash('sha256').update(id).digest('hex').slice(0, 12);

export const DEFAULT_FIXED = ['Gustav', 'Jonte'];

/**
 * En körning, utan filer och miljövariabler (så att den går att testa).
 * state: den krypterade datan (matcher m.m.). cache: { quota, lastCheck, checked: { id: tid } } (Actions-cache, inte i repot).
 * Returnerar { state, cache, changed, reason, calls, checked, fetchedAll }.
 */
export async function runOnce({ state, cache, players, provider, now, force = false, opts = {}, pauseMs = 0, log = () => {} }) {
  const next = structuredClone(state?.v === 2 ? state : emptyState());
  const c = structuredClone(cache ?? {});
  c.checked ??= {};
  delete next.quota; // flyttat till cachen
  delete next.interval;
  c.quota = rollQuota(c.quota, now, { limit: opts.limit ?? 3000, timeZone: opts.timeZone });
  next.schedule = { interval: opts.interval ?? 20, hours: opts.activeHours ?? '18-3' };

  const { probes, fixedFound } = pickProbes(players, now, { fixed: opts.fixed ?? DEFAULT_FIXED, extra: opts.extra ?? 1, interval: opts.interval ?? 20 });
  const d = decide({ quota: c.quota, lastCheck: c.lastCheck, now, force, probeCost: probes.length, opts });
  const fixedWanted = (opts.fixed ?? DEFAULT_FIXED).length;
  // Syns som en varning på körningen i GitHub (utan namn).
  if (fixedFound < fixedWanted) log(`::warning::Bara ${fixedFound} av ${fixedWanted} spelare i ALWAYS_CHECK finns i PLAYERS. Kolla stavningen.`);
  if (!d.run) return { state: next, cache: c, changed: false, reason: d.reason, calls: 0, checked: 0, fetchedAll: false };

  let calls = 0;
  let changed = false;
  const results = new Map();
  const fetchOne = async (p, label) => {
    calls++;
    try {
      const res = await provider.getProfile(p);
      results.set(playerId(p), res);
      return res;
    } catch (err) {
      // Inga namn i loggen: repot är publikt.
      log(`${label}: kunde inte hämtas (${err.response?.status ?? String(err.message).slice(0, 80)}).`);
      return null;
    } finally {
      if (pauseMs) await new Promise((r) => setTimeout(r, pauseMs));
    }
  };
  const idx = (p) => players.indexOf(p) + 1;

  // 1. Kolla de utvalda (eller alla, med knappen).
  const first = force ? players : probes;
  let played = false;
  for (const p of first) {
    const res = await fetchOne(p, `Spelare ${idx(p)} av ${players.length}`);
    if (res && hasNew(next.players[playerId(p)], res)) played = true;
  }
  // 2. Har någon spelat: hämta alla andra också.
  let fetchedAll = force;
  if (played && !force) {
    log(`Någon av de ${first.length} kollade har spelat: hämtar övriga ${players.length - first.length}.`);
    for (const p of players) if (!first.includes(p)) await fetchOne(p, `Spelare ${idx(p)} av ${players.length}`);
    fetchedAll = true;
  }

  // 3. Slå ihop.
  const ids = new Set(players.map(playerId));
  for (const p of players) {
    const id = playerId(p);
    const res = results.get(id);
    if (!res) continue;
    const merged = mergePlayer(next.players[id], { ...res, now, nick: p.nick, from: c.checked[cacheKey(id)] ?? null });
    if (merged.changed) {
      changed = true;
      log(`Spelare ${idx(p)} av ${players.length}: ${merged.newMatches} nya rankade matcher${merged.newMatches > 1 ? ' (K/D fördelad jämnt, gissning)' : ''}.`);
    }
    delete merged.newMatches;
    delete merged.changed;
    if (merged.nick !== next.players[id]?.nick) changed = true;
    next.players[id] = merged;
    c.checked[cacheKey(id)] = now;
  }
  for (const id of Object.keys(next.players)) if (!ids.has(id)) { delete next.players[id]; changed = true; }
  const order = players.map(playerId);
  if (JSON.stringify(order) !== JSON.stringify(next.order)) { next.order = order; changed = true; }

  c.quota.used += calls;
  c.quota.dayUsed += calls;
  c.lastCheck = now;
  if (changed) next.lastFetch = now;
  return { state: next, cache: c, changed, reason: d.reason, calls, checked: results.size, fetchedAll };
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
  // Tillfällig kontroll: stämmer rankgränserna (Koppar V = 1000, 100 RP per division) med Arenyzes ranknamn?
  if (env.RANK_CHECK === 'true' && state.v === 2) {
    const tiers = ['COPPER', 'BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'EMERALD', 'DIAMOND', 'CHAMPION'];
    const roman = ['V', 'IV', 'III', 'II', 'I'];
    const guess = (rp) => { const i = Math.floor((rp - 1000) / 100); if (i < 0) return '?'; if (i >= 35) return 'CHAMPION'; return `${tiers[Math.floor(i / 5)]} ${roman[i % 5]}`; };
    let ok = 0; let bad = 0; const badEx = new Set(); const seen = new Set();
    for (const p of Object.values(state.players)) for (const m of p.matches) {
      if (!m.rank) continue;
      seen.add(String(m.rank).toUpperCase());
      const g = guess(m.rp);
      if (String(m.rank).toUpperCase().startsWith(g)) ok++; else { bad++; badEx.add(`${Math.floor(m.rp / 100) * 100}-tal: ${m.rank} (gissat ${g})`); }
    }
    console.log(`::notice title=rankcheck::${ok} stämmer, ${bad} stämmer inte. Ranknamn: ${[...seen].join(', ')}. Avvikelser: ${[...badEx].slice(0, 10).join('; ')}`);
  }
  if (state.v !== 2) console.log('Gammalt dataformat: börjar om med matchhistorik från Arenyze.');
  const before = JSON.stringify(state);

  let cache = {};
  if (existsSync(CACHE_FILE)) {
    try { cache = JSON.parse(readFileSync(CACHE_FILE, 'utf8')); } catch { cache = {}; }
  }

  const provider = createProvider({ apiKey: env.R6_API_KEY, allowedBoards, mockFile: env.R6_MOCK_FILE });
  const fixed = (env.ALWAYS_CHECK || DEFAULT_FIXED.join(',')).split(',').map((x) => x.trim()).filter(Boolean);
  const result = await runOnce({
    state,
    cache,
    players,
    provider,
    now,
    force,
    pauseMs: env.R6_MOCK_FILE ? 0 : 1500,
    log: (m) => console.log(m),
    opts: {
      interval: Number(env.INTERVAL_MINUTES) || 20,
      limit: Number(env.MONTHLY_LIMIT) || 3000,
      activeHours: env.ACTIVE_HOURS || '18-3',
      timeZone: env.TIMEZONE || 'Europe/Stockholm',
      fixed,
      extra: Number(env.EXTRA_CHECKS) || 1,
    },
  });
  const next = result.state;
  writeFileSync(CACHE_FILE, JSON.stringify(result.cache));

  // Uppdatera-knappen behöver en GitHub-token för att starta workflowet. Den sparas krypterad i datan,
  // så bara den som har lösenordet kan använda den.
  if (env.DISPATCH_TOKEN) next.dispatch = { token: env.DISPATCH_TOKEN, repo: env.GITHUB_REPOSITORY || null, workflow: 'tracker.yml', ref: env.GITHUB_REF_NAME || 'main' };
  else delete next.dispatch;

  const q = result.cache.quota;
  console.log(`${result.calls ? `Kollade ${result.checked} spelare${result.fetchedAll ? ' (alla)' : ''}` : 'Kollade inte'} (${result.reason}). ${result.calls} anrop nu, ${q.used} av ${q.limit} den här månaden, ${q.dayUsed} av ${q.dayBudget} i dag.`);

  if (JSON.stringify(next) === before) {
    console.log('Inget nytt, datafilen sparas inte.');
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
