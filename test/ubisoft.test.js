import test from 'node:test';
import assert from 'node:assert/strict';
import { createUbisoftProvider, splitFullProfiles, UbisoftError } from '../src/provider-ubisoft.js';
import { runOnce } from '../src/poll.js';
import { emptyState, playerId } from '../src/detect.js';

const players = [
  { ubisoft: 'Alpha', platform: 'uplay', nick: 'A' },
  { ubisoft: 'Bravo', platform: 'uplay', nick: 'B' },
  { ubisoft: 'Charlie', platform: 'uplay', nick: 'C' },
];
const PID = { alpha: 'aaaaaaaa-0000-0000-0000-000000000001', bravo: 'aaaaaaaa-0000-0000-0000-000000000002', charlie: 'aaaaaaaa-0000-0000-0000-000000000003' };

// Låtsas-Ubisoft. stats[namn] = { wins, losses, kills, deaths, rp }
function fakeUbisoft(stats, opts = {}) {
  const log = { logins: 0, lookups: 0, full: 0, requests: [] };
  const fetchImpl = async (url, init) => {
    const u = new URL(url);
    log.requests.push({ path: u.pathname, headers: init.headers });
    const json = (status, body) => ({ status, text: async () => JSON.stringify(body) });
    if (u.pathname === '/v3/profiles/sessions') {
      log.logins++;
      if (opts.badPassword) return json(401, { message: 'Invalid credentials' });
      if (opts.twoFactor) return json(200, { twoFactorAuthenticationTicket: 'x', ticket: null });
      return json(200, { ticket: 'T' + log.logins, sessionId: 'S' + log.logins, expiration: opts.expiration ?? '2099-01-01T00:00:00Z' });
    }
    if (opts.expireTicketOnce && init.headers.Authorization === 'Ubi_v1 t=T1') return json(401, {});
    if (u.pathname === '/v3/profiles') {
      log.lookups++;
      const name = u.searchParams.get('nameOnPlatform').toLowerCase();
      if (!PID[name]) return json(200, { profiles: [] });
      return json(200, { profiles: [{ profileId: PID[name], nameOnPlatform: name }] });
    }
    if (u.pathname.endsWith('/skill/full_profiles')) {
      log.full++;
      const ids = u.searchParams.get('profile_ids').split(',');
      const byId = Object.fromEntries(Object.entries(PID).map(([n, id]) => [id, n]));
      // Ubisofts eget format: alla spelare i samma lista, profil-ID och säsong inne i "profile".
      return json(200, {
        platform_families_full_profiles: [{
          platform_family: 'pc',
          board_ids_full_profiles: [{
            board_id: 'ranked',
            full_profiles: ids.map((id) => {
              const s = stats[byId[id]] ?? {};
              return {
                profile: { id, season_id: 44, rank: 15, rank_points: s.rp ?? 2500, kills: s.kills ?? 0, deaths: s.deaths ?? 0, wins: s.wins ?? 0, losses: s.losses ?? 0 },
                season_statistics: { kills: s.kills ?? 0, deaths: s.deaths ?? 0, match_outcomes: { wins: s.wins ?? 0, losses: s.losses ?? 0, abandons: 0 } },
              };
            }),
          }],
        }],
      });
    }
    return json(404, {});
  };
  return { fetchImpl, log };
}

test('splitFullProfiles klarar både Ubisofts och Arenyzes format', () => {
  const ubi = { platform_families_full_profiles: [{ board_ids_full_profiles: [{ board_id: 'ranked', full_profiles: [
    { profile: { id: 'X', season_id: 44 }, season_statistics: {} },
    { profile: { id: 'Y', season_id: 44 }, season_statistics: {} },
  ] }] }] };
  const s = splitFullProfiles(ubi, ['X', 'Y']);
  assert.deepEqual(Object.keys(s).sort(), ['x', 'y']);
  assert.equal(s.x.platform_families_full_profiles[0].board_ids_full_profiles[0].full_profiles[0].season_id, 44);
  const aren = { platform_families_full_profiles: [{ profile_id: 'Z', board_ids_full_profiles: [{ board_id: 'ranked', full_profiles: [{ profile: {}, season_id: 44, season_statistics: {} }] }] }] };
  assert.deepEqual(Object.keys(splitFullProfiles(aren, ['Z'])), ['z']);
});

test('loggar in, slår upp ID:n och hämtar alla i ett anrop', async () => {
  const { fetchImpl, log } = fakeUbisoft({ alpha: { wins: 3, kills: 30 }, bravo: { losses: 2 } });
  const cache = { session: null, profileIds: {} };
  const p = createUbisoftProvider({ email: 'e', password: 'p', cache, fetchImpl });
  const snaps = await p.getSnapshots(players);
  assert.equal(log.logins, 1);
  assert.equal(log.lookups, 3);
  assert.equal(log.full, 1);
  assert.deepEqual(snaps[0].boards.ranked, { wins: 3, losses: 0, abandons: 0, kills: 30, deaths: 0, rp: 2500, rank: 15 });
  assert.equal(snaps[1].boards.ranked.losses, 2);
  assert.equal(snaps[0].seasonId, 44);
  // Rätt headers efter inloggning
  const last = log.requests.at(-1).headers;
  assert.equal(last.Authorization, 'Ubi_v1 t=T1');
  assert.equal(last['Ubi-SessionId'], 'S1');
  assert.ok(last['Ubi-AppId']);
});

test('nästa körning återanvänder sessionen och ID:n', async () => {
  const { fetchImpl, log } = fakeUbisoft({});
  const cache = { session: null, profileIds: {} };
  await createUbisoftProvider({ email: 'e', password: 'p', cache, fetchImpl }).getSnapshots(players);
  await createUbisoftProvider({ email: 'e', password: 'p', cache, fetchImpl }).getSnapshots(players);
  assert.equal(log.logins, 1);
  assert.equal(log.lookups, 3);
  assert.equal(log.full, 2);
});

test('utgången session → loggar in igen automatiskt', async () => {
  const { fetchImpl, log } = fakeUbisoft({}, { expireTicketOnce: true });
  const cache = { session: null, profileIds: {} };
  await createUbisoftProvider({ email: 'e', password: 'p', cache, fetchImpl }).getSnapshots(players);
  assert.equal(log.logins, 2);
  assert.equal(cache.session.ticket, 'T2');
});

test('session som snart går ut förnyas innan den används', async () => {
  const { fetchImpl, log } = fakeUbisoft({});
  const cache = { session: { ticket: 'OLD', sessionId: 'S', appId: 'x', expiration: new Date(Date.now() + 60_000).toISOString() }, profileIds: {} };
  await createUbisoftProvider({ email: 'e', password: 'p', cache, fetchImpl }).getSnapshots(players);
  assert.equal(log.logins, 1);
});

test('fel lösenord ger tydligt fel (status 401)', async () => {
  const { fetchImpl } = fakeUbisoft({}, { badPassword: true });
  const p = createUbisoftProvider({ email: 'e', password: 'p', fetchImpl });
  await assert.rejects(p.getSnapshots(players), (e) => e instanceof UbisoftError && e.status === 401 && /fel e-post eller lösenord/.test(e.message));
});

test('429 vid inloggning → ger upp direkt utan att prova fler app-ID', async () => {
  let logins = 0;
  const fetchImpl = async () => { logins++; return { status: 429, text: async () => '{"message":"Too many calls per IP address."}' }; };
  const p = createUbisoftProvider({ email: 'e', password: 'p', fetchImpl });
  await assert.rejects(p.getSnapshots(players), (e) => e.status === 429);
  assert.equal(logins, 1);
});

test('tvåstegsverifiering ger tydligt fel', async () => {
  const { fetchImpl } = fakeUbisoft({}, { twoFactor: true });
  const p = createUbisoftProvider({ email: 'e', password: 'p', fetchImpl });
  await assert.rejects(p.getSnapshots(players), (e) => e.status === 409 && /tvåstegsverifiering/.test(e.message));
});

test('felstavat namn ger fel utan att visa namnet', async () => {
  const { fetchImpl } = fakeUbisoft({});
  const p = createUbisoftProvider({ email: 'e', password: 'p', fetchImpl });
  await assert.rejects(p.getSnapshots([...players, { ubisoft: 'Nobody', platform: 'uplay' }]), (e) => /Kolla stavningen/.test(e.message) && !/Nobody/.test(e.message));
});

test('hela kedjan: två spelar ihop → räknas', async () => {
  const stats = {};
  const { fetchImpl } = fakeUbisoft(stats);
  const cache = { session: null, profileIds: {} };
  const provider = () => createUbisoftProvider({ email: 'e', password: 'p', cache, fetchImpl });
  const opts = { activeHours: '0-24' };
  let r = await runOnce({ state: emptyState('t0'), players, provider: provider(), now: '2026-12-14T20:00:00Z', opts });
  assert.equal(r.event, 'init');
  stats.alpha = { wins: 1, kills: 7, deaths: 3, rp: 2522 };
  stats.charlie = { wins: 1, kills: 4, deaths: 5, rp: 2519 };
  r = await runOnce({ state: r.state, players, provider: provider(), now: '2026-12-14T20:15:00Z', opts });
  assert.equal(r.event, 'waiting');
  r = await runOnce({ state: r.state, players, provider: provider(), now: '2026-12-14T20:30:00Z', opts });
  assert.equal(r.event, 'counted');
  const sess = r.state.sessions[0];
  assert.deepEqual(Object.keys(sess.players).sort(), [playerId(players[0]), playerId(players[2])].sort());
  assert.equal(sess.players[playerId(players[0])].rpChange, 22);
  assert.equal(r.calls, 1); // bara statistik-anropet, inget login eller uppslag
});
