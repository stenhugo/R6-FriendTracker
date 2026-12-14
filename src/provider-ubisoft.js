// Hämtar statistik direkt från Ubisoft, samma källa som Arenyze och andra trackers använder.
// Kräver ett Ubisoft-konto för trackern (UBI_EMAIL / UBI_PASSWORD), utan tvåstegsverifiering.
//
// Flöde per körning:
//  1. Återanvänd sparad session om den gäller, annars logga in (v3/profiles/sessions).
//  2. Slå upp profil-ID för spelare som saknar det (v3/profiles?nameOnPlatform=...). ID:n sparas.
//  3. Hämta allas statistik i ETT anrop (skill/full_profiles).
import { normalizeProfile } from './provider.js';

const BASE = 'https://public-ubiservices.ubi.com';
const SPACE_ID = '0d2ae42d-4c27-4cb7-af6c-2099062302bb'; // Rainbow Six Siege (crossplay)
// Ubi-AppId som brukar användas av R6-trackers. Går att byta med UBI_APP_ID om Ubisoft ändrar något.
export const DEFAULT_APP_IDS = ['3587dcbb-7f81-457c-9781-0e3f29f6f56a', 'e3d5ea9e-50bd-43b7-88bf-39794f4e3d40'];
const FAMILY = { uplay: 'pc', psn: 'console', xbl: 'console' };

export class UbisoftError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

/** Delar upp ett full_profiles-svar (en eller flera spelare) per profil-ID. */
export function splitFullProfiles(raw, requestedIds) {
  const out = {};
  const families = raw?.platform_families_full_profiles ?? [];
  for (const fam of families) {
    for (const board of fam.board_ids_full_profiles ?? []) {
      for (const entry of board.full_profiles ?? []) {
        const pid = entry.profile?.id ?? entry.profile?.profile_id ?? fam.profile_id ?? (requestedIds.length === 1 ? requestedIds[0] : null);
        if (!pid) continue;
        const key = String(pid).toLowerCase();
        out[key] ??= { platform_families_full_profiles: [{ board_ids_full_profiles: [] }] };
        const boards = out[key].platform_families_full_profiles[0].board_ids_full_profiles;
        let b = boards.find((x) => x.board_id === board.board_id);
        if (!b) boards.push((b = { board_id: board.board_id, full_profiles: [] }));
        b.full_profiles.push({ ...entry, season_id: entry.season_id ?? entry.profile?.season_id });
      }
    }
  }
  return out;
}

export function createUbisoftProvider({
  email,
  password,
  appId = null,
  allowedBoards = null,
  cache = { session: null, profileIds: {} }, // muteras: sessionen och ID:n sparas av track.js
  fetchImpl = globalThis.fetch,
  log = () => {},
  now = () => Date.now(),
}) {
  if (!email || !password) throw new Error('UBI_EMAIL och UBI_PASSWORD saknas.');
  const appIds = appId ? [appId] : DEFAULT_APP_IDS;
  let calls = 0;

  async function request(path, { method = 'GET', headers = {}, body } = {}) {
    calls++;
    const res = await fetchImpl(BASE + path, {
      method,
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        'User-Agent': 'r6-friendtracker (GitHub Actions)',
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* inte JSON */ }
    return { status: res.status, json, text };
  }

  async function login(app) {
    const basic = Buffer.from(`${email}:${password}`).toString('base64');
    const r = await request('/v3/profiles/sessions', {
      method: 'POST',
      headers: { Authorization: `Basic ${basic}`, 'Ubi-AppId': app },
      body: { rememberMe: true },
    });
    if (r.status === 200 && r.json?.ticket) {
      if (r.json.twoFactorAuthenticationTicket && !r.json.sessionId) {
        throw new UbisoftError('Kontot har tvåstegsverifiering påslagen. Stäng av den för trackerns Ubisoft-konto.', 409);
      }
      cache.session = { ticket: r.json.ticket, sessionId: r.json.sessionId, expiration: r.json.expiration, appId: app };
      log(`Ubisoft: inloggad (sessionen gäller till ${r.json.expiration}).`);
      return cache.session;
    }
    if (r.json?.twoFactorAuthenticationTicket) {
      throw new UbisoftError('Kontot har tvåstegsverifiering påslagen. Stäng av den för trackerns Ubisoft-konto.', 409);
    }
    const why = r.status === 401 ? 'fel e-post eller lösenord'
      : r.status === 429 ? 'Ubisoft spärrar just den här GitHub-servern (för många anrop från samma IP), nästa körning får oftast en annan'
      : `status ${r.status}`;
    throw new UbisoftError(`Ubisoft-inloggning misslyckades: ${why}. Svar: ${(r.text || '').slice(0, 200)}`, r.status);
  }

  async function session(forceNew = false) {
    const s = cache.session;
    const valid = s && s.ticket && Date.parse(s.expiration) - now() > 10 * 60_000;
    if (valid && !forceNew) return s;
    let lastErr;
    for (const app of appIds) {
      try { return await login(app); } catch (e) { lastErr = e; if ([401, 409, 429].includes(e.status)) throw e; }
    }
    throw lastErr;
  }

  const authHeaders = (s) => ({ Authorization: `Ubi_v1 t=${s.ticket}`, 'Ubi-SessionId': s.sessionId, 'Ubi-AppId': s.appId });

  // Gör ett autentiserat anrop. Vid 401 loggar vi in på nytt en gång.
  async function authed(path) {
    let s = await session();
    let r = await request(path, { headers: authHeaders(s) });
    if (r.status === 401) {
      s = await session(true);
      r = await request(path, { headers: authHeaders(s) });
    }
    return r;
  }

  async function profileId(player) {
    const key = `${player.platform ?? 'uplay'}:${player.ubisoft.toLowerCase()}`;
    if (cache.profileIds[key]) return cache.profileIds[key];
    const platform = player.platform ?? 'uplay';
    const r = await authed(`/v3/profiles?nameOnPlatform=${encodeURIComponent(player.ubisoft)}&platformType=${platform}`);
    const prof = r.json?.profiles?.[0];
    if (r.status !== 200 || !prof?.profileId) {
      throw new UbisoftError(`Hittade inte en spelare i PLAYERS hos Ubisoft (status ${r.status}). Kolla stavningen.`, r.status);
    }
    cache.profileIds[key] = prof.profileId;
    return prof.profileId;
  }

  return {
    batch: true,
    get calls() { return calls; },
    async getSnapshots(players) {
      const ids = [];
      for (const p of players) ids.push(await profileId(p));

      const result = {};
      // Ett anrop per plattformsfamilj (pc / console).
      const families = [...new Set(players.map((p) => FAMILY[p.platform ?? 'uplay'] ?? 'pc'))];
      for (const fam of families) {
        const idx = players.map((p, i) => i).filter((i) => (FAMILY[players[i].platform ?? 'uplay'] ?? 'pc') === fam);
        const famIds = idx.map((i) => ids[i]);
        const path = `/v2/spaces/${SPACE_ID}/title/r6s/skill/full_profiles?profile_ids=${famIds.join(',')}&platform_families=${fam}`;
        const r = await authed(path);
        if (r.status !== 200) {
          throw new UbisoftError(`Ubisoft-statistik svarade med status ${r.status}: ${(r.text || '').slice(0, 200)}`, r.status);
        }
        const split = splitFullProfiles(r.json, famIds);
        for (const i of idx) {
          const raw = split[String(ids[i]).toLowerCase()];
          if (!raw) throw new UbisoftError(`Ubisoft skickade ingen statistik för spelare ${i + 1} av ${players.length}.`, 200);
          result[i] = normalizeProfile(raw, allowedBoards);
        }
      }
      return players.map((p, i) => result[i]);
    },
  };
}
