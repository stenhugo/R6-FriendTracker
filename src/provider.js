// Hämtar statistik via r6-data.js (r6.arenyze.com) och gör om den till ett enkelt format:
// { snapshot: { seasonId, boards: { ranked: {...}, ... } }, history: [{ t, rp, rank }], fetchedAt }
import { readFileSync } from 'node:fs';
import r6pkg from 'r6-data.js';
import { parseRankHistory } from './history.js';

const { R6Client } = r6pkg;

export function normalizeProfile(profile, allowedBoards = null) {
  const families = profile?.stats?.platform_families_full_profiles
    ?? profile?.platform_families_full_profiles
    ?? [];
  const boards = {};
  let seasonId = 0;
  let updatedAt = null;

  for (const family of families) {
    for (const board of family.board_ids_full_profiles ?? []) {
      const id = board.board_id;
      if (allowedBoards && !allowedBoards.includes(id)) continue;
      const profiles = board.full_profiles ?? [];
      if (!profiles.length) continue;
      // Nyaste säsongen för just den här tavlan.
      const latest = profiles.reduce((a, b) => ((b.season_id ?? 0) > (a.season_id ?? 0) ? b : a));
      const ss = latest.season_statistics ?? {};
      const mo = ss.match_outcomes ?? {};
      const p = latest.profile ?? {};
      const entry = {
        wins: num(mo.wins ?? p.wins),
        losses: num(mo.losses ?? p.losses),
        abandons: num(mo.abandons ?? p.abandon),
        kills: num(ss.kills ?? p.kills),
        deaths: num(ss.deaths ?? p.deaths),
      };
      // Rankpoäng finns bara för ranked. Saknas de lämnas fälten bort.
      if (p.rank_points != null) {
        entry.rp = num(p.rank_points);
        entry.rank = num(p.rank);
      }
      const prev = boards[id];
      boards[id] = prev ? sumEntries(prev, entry) : entry;
      seasonId = Math.max(seasonId, latest.season_id ?? 0);
      if (p.update_time && (!updatedAt || p.update_time > updatedAt)) updatedAt = p.update_time;
    }
  }
  // updatedAt används bara för felsökning i loggen, inte i matchlogiken.
  return updatedAt ? { seasonId, boards, updatedAt } : { seasonId, boards };
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function sumEntries(a, b) {
  const out = {};
  for (const k of ['wins', 'losses', 'abandons', 'kills', 'deaths']) out[k] = (a[k] ?? 0) + (b[k] ?? 0);
  // RP och rank summeras inte, högsta värdet gäller.
  for (const k of ['rp', 'rank']) if (a[k] != null || b[k] != null) out[k] = Math.max(a[k] ?? 0, b[k] ?? 0);
  return out;
}

// Det trackern behöver ur ett profilsvar: säsongsstatistik, rankad historik och när Arenyze hämtade datan.
export function toResult(profile, allowedBoards = null) {
  return {
    snapshot: normalizeProfile(profile, allowedBoards),
    history: parseRankHistory(profile),
    fetchedAt: profile?.stats?._cache?.fetchedAt ?? null,
  };
}

const PLATFORM_FAMILY = { uplay: 'pc', psn: 'psn', xbl: 'xbl' };

export function createProvider({ apiKey, allowedBoards = null, mockFile = null }) {
  if (mockFile) {
    // Används i tester: filen innehåller { "<ubisoftnamn>": <profilsvar> }.
    return {
      async getProfile(player) {
        const all = JSON.parse(readFileSync(mockFile, 'utf8'));
        const profile = all[player.ubisoft];
        if (!profile) throw new Error(`Mock saknar spelaren ${player.ubisoft}`);
        return toResult(profile, allowedBoards);
      },
    };
  }

  if (!apiKey) throw new Error('R6_API_KEY saknas. Skapa en nyckel på r6.arenyze.com och lägg den som GitHub Secret.');
  const client = new R6Client({ apiKey });
  return {
    async getProfile(player) {
      const platform = player.platform ?? 'uplay';
      const params = {
        nameOnPlatform: player.ubisoft,
        platformType: platform,
        platform_families: PLATFORM_FAMILY[platform] ?? 'pc',
      };
      // Ett nytt försök vid tillfälliga serverfel (5xx) innan vi ger upp för den här körningen.
      for (let attempt = 1; ; attempt++) {
        try {
          const profile = await client.players.getProfile(params);
          return toResult(profile, allowedBoards);
        } catch (err) {
          const status = err.response?.status;
          const body = err.response?.data;
          const detail = body == null ? '' : (typeof body === 'string' ? body : JSON.stringify(body)).slice(0, 300);
          // Inga spelarnamn i loggen: repot är publikt och loggarna syns för alla.
          console.warn(`API-svar: status ${status ?? '?'}${detail ? `, svar: ${detail.split(player.ubisoft).join('<spelare>')}` : ''}`);
          if (attempt < 2 && status >= 500) {
            await new Promise((r) => setTimeout(r, 4000));
            continue;
          }
          throw err;
        }
      }
    },
  };
}
