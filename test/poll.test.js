import test from 'node:test';
import assert from 'node:assert/strict';
import { inActiveHours, probeIndex, hasPlayed, runOnce } from '../src/poll.js';
import { emptyState, step, playerId } from '../src/detect.js';

const players = ['A', 'B', 'C', 'D', 'E'].map((n) => ({ ubisoft: n, platform: 'uplay', nick: n }));
const ids = players.map(playerId);
const snap = (r = {}) => ({ seasonId: 44, boards: { ranked: { wins: 0, losses: 0, abandons: 0, kills: 0, deaths: 0, ...r } } });

// Låtsas-API som räknar anrop och ger den statistik vi säger.
function fakeProvider(table) {
  const p = { calls: 0, async getSnapshot(pl) { p.calls++; return table[pl.ubisoft]; } };
  return p;
}
const base = () => step(emptyState('t'), players, Object.fromEntries(ids.map((id) => [id, snap()])), 't').state;
// Stockholm är UTC+1 i december.
const at = (hhmm) => `2026-12-14T${hhmm}:00Z`;

test('speltider över midnatt (16-2, Stockholmstid)', () => {
  assert.equal(inActiveHours(at('14:59'), '16-2'), false); // 15:59 i Sthlm
  assert.equal(inActiveHours(at('15:00'), '16-2'), true);  // 16:00
  assert.equal(inActiveHours(at('00:30'), '16-2'), true);  // 01:30
  assert.equal(inActiveHours(at('01:00'), '16-2'), false); // 02:00
  assert.equal(inActiveHours(at('09:00'), '0-24'), true);
  assert.equal(inActiveHours(at('11:30'), '12-14,18-1'), true); // 12:30
  assert.throws(() => inActiveHours(at('11:30'), 'kväll'));
});

test('en ny spelare kollas varje körning, i tur och ordning', () => {
  const seen = [0, 1, 2, 3, 4, 5].map((n) => probeIndex(new Date(Date.UTC(2026, 11, 14, 16, n * 15)).toISOString(), 5));
  assert.deepEqual(new Set(seen.slice(0, 5)).size, 5);
  assert.equal(seen[5], seen[0]);
});

test('utanför speltid görs inga anrop', async () => {
  const prov = fakeProvider(Object.fromEntries(players.map((p) => [p.ubisoft, snap()])));
  const r = await runOnce({ state: base(), players, provider: prov, now: at('09:00') });
  assert.equal(r.event, 'offhours');
  assert.equal(prov.calls, 0);
});

test('ingen har spelat → bara ett anrop', async () => {
  const prov = fakeProvider(Object.fromEntries(players.map((p) => [p.ubisoft, snap()])));
  const r = await runOnce({ state: base(), players, provider: prov, now: at('18:00') });
  assert.equal(r.event, 'idle');
  assert.equal(prov.calls, 1);
});

test('kollad spelare har spelat → alla hämtas och matchen börjar avgöras', async () => {
  const table = Object.fromEntries(players.map((p) => [p.ubisoft, snap({ wins: 1, kills: 3 })]));
  const prov = fakeProvider(table);
  const r = await runOnce({ state: base(), players, provider: prov, now: at('18:00') });
  assert.equal(r.event, 'waiting');
  assert.equal(prov.calls, 5);
});

test('väntande match hämtar alla även efter speltid, tills den är avgjord', async () => {
  const table = Object.fromEntries(players.map((p) => [p.ubisoft, snap({ wins: 1 })]));
  let s = (await runOnce({ state: base(), players, provider: fakeProvider(table), now: at('00:50') })).state;
  const prov = fakeProvider(table);
  const r = await runOnce({ state: s, players, provider: prov, now: at('01:05') }); // 02:05, utanför
  assert.equal(r.event, 'counted');
  assert.equal(prov.calls, 5);
});

test('två som spelar ihop upptäcks inom några körningar oavsett vem som kollas', async () => {
  // D och E har spelat. Kör tills någon av dem råkar kollas.
  const table = Object.fromEntries(players.map((p, i) => [p.ubisoft, i >= 3 ? snap({ wins: 1, kills: 4 }) : snap()]));
  let s = base();
  let found = null;
  for (let n = 0; n < 5 && found === null; n++) {
    const now = new Date(Date.UTC(2026, 11, 14, 17, n * 15)).toISOString();
    const r = await runOnce({ state: s, players, provider: fakeProvider(table), now });
    s = r.state;
    if (r.event === 'waiting') found = n;
  }
  assert.notEqual(found, null);
  assert.ok(found <= 3);
  const r = await runOnce({ state: s, players, provider: fakeProvider(table), now: at('19:00') });
  assert.equal(r.event, 'counted');
  assert.deepEqual(Object.keys(r.state.sessions[0].players).sort(), [ids[3], ids[4]].sort());
});

test('hasPlayed jämför matcher och kills men bryr sig inte om RP', () => {
  assert.equal(hasPlayed(snap({ rp: 10 }), snap({ rp: 0 })), false);
  assert.equal(hasPlayed(snap({ losses: 1 }), snap()), true);
  assert.equal(hasPlayed(snap(), undefined), true);
});

test('fel från API:t kastas vidare så att körningen hoppas över', async () => {
  const prov = { async getSnapshot() { throw new Error('503'); } };
  await assert.rejects(runOnce({ state: base(), players, provider: prov, now: at('18:00') }), /503/);
});
