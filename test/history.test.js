import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRankHistory, mergePlayer, recompute } from '../src/history.js';
import { rollQuota, decide, inActiveHours, activeMinutes } from '../src/schedule.js';
import { runOnce } from '../src/track.js';

const H = (list) => ({ history: { data: { history: { data: list.map(([t, v]) => [t, { value: v, metadata: { rank: 'GOLD II' } }]) } } } });
const snap = (ranked = {}, standard = null) => ({
  seasonId: 44,
  boards: {
    ranked: { wins: 0, losses: 0, abandons: 0, kills: 0, deaths: 0, rp: 3000, ...ranked },
    ...(standard ? { standard: { wins: 0, losses: 0, abandons: 0, kills: 0, deaths: 0, ...standard } } : {}),
  },
});

test('rankad historik tolkas och sorteras äldst först', () => {
  const h = parseRankHistory(H([['2026-12-09T23:50:00+00:00', 3020], ['2026-12-09T23:28:00+00:00', 3000]]));
  assert.deepEqual(h.map((x) => x.rp), [3000, 3020]);
  assert.equal(h[0].t, '2026-12-09T23:28:00.000Z');
  assert.deepEqual(parseRankHistory({}), []);
});

test('RP-förändring ger resultat, stora hopp räknas som säsongsbyte', () => {
  const l = recompute([{ t: 'a', rp: 1000 }, { t: 'b', rp: 1025 }, { t: 'c', rp: 1003 }, { t: 'd', rp: 3000 }]);
  assert.deepEqual(l.map((m) => m.result), [null, 'W', 'L', null]);
  assert.deepEqual(l.map((m) => m.delta), [null, 25, -22, null]);
});

test('historiken växer och dubbletter slås ihop', () => {
  let p = mergePlayer(null, { history: parseRankHistory(H([['2026-12-10T20:00:00Z', 1000], ['2026-12-10T20:30:00Z', 1020]])), snapshot: snap(), now: 't1', nick: 'A' });
  assert.equal(p.matches.length, 2);
  p = mergePlayer(p, { history: parseRankHistory(H([['2026-12-10T20:30:00Z', 1020], ['2026-12-10T21:00:00Z', 1000]])), snapshot: snap(), now: 't2' });
  assert.equal(p.matches.length, 3);
  assert.equal(p.matches[2].result, 'L');
  assert.equal(p.nick, 'A');
});

test('K/D sätts när exakt en ny rankad match tillkommit', () => {
  let p = mergePlayer(null, { history: parseRankHistory(H([['2026-12-10T20:00:00Z', 1000]])), snapshot: snap({ wins: 5, kills: 50, deaths: 40 }), now: 't1' });
  p = mergePlayer(p, { history: parseRankHistory(H([['2026-12-10T20:00:00Z', 1000], ['2026-12-10T20:30:00Z', 1022]])), snapshot: snap({ wins: 6, kills: 58, deaths: 43 }), now: 't2' });
  assert.equal(p.matches[1].k, 8);
  assert.equal(p.matches[1].d, 3);
  // Två nya på en gång: ingen K/D (går inte att dela upp).
  p = mergePlayer(p, { history: parseRankHistory(H([['2026-12-10T21:00:00Z', 1040], ['2026-12-10T21:30:00Z', 1060]])), snapshot: snap({ wins: 8, kills: 70, deaths: 50 }), now: 't3' });
  assert.equal(p.matches[3].k, undefined);
});

test('övriga lägen sparas som pass', () => {
  let p = mergePlayer(null, { history: [], snapshot: snap({}, { wins: 2, kills: 10, deaths: 10 }), now: 't1' });
  p = mergePlayer(p, { history: [], snapshot: snap({}, { wins: 4, losses: 1, kills: 30, deaths: 20 }), now: 't2' });
  assert.deepEqual(p.other, [{ board: 'standard', from: 't1', to: 't2', w: 2, l: 1, a: 0, k: 20, d: 10 }]);
  // Ingen ändring: inget nytt pass.
  p = mergePlayer(p, { history: [], snapshot: snap({}, { wins: 4, losses: 1, kills: 30, deaths: 20 }), now: 't3' });
  assert.equal(p.other.length, 1);
});

test('speltider och aktiva minuter', () => {
  assert.equal(inActiveHours('2026-12-14T14:59:00Z', '16-2'), false); // 15:59 Sthlm
  assert.equal(inActiveHours('2026-12-14T00:30:00Z', '16-2'), true); // 01:30
  assert.equal(activeMinutes('16-2'), 600);
  assert.equal(activeMinutes('0-24'), 1440);
});

test('kvoten: 40 min när den räcker, glesare annars, knappen går alltid före', () => {
  const now = '2026-12-01T17:00:00Z';
  const q5 = rollQuota(null, now, { limit: 3000, players: 5 });
  assert.equal(q5.dayBudget, 87); // 2700 / 31 dagar
  const d5 = decide({ quota: q5, lastFetch: '2026-12-01T16:21:00Z', now, players: 5 });
  assert.equal(d5.interval, 40);
  assert.equal(d5.run, true);
  const q7 = rollQuota(null, now, { limit: 3000, players: 7 });
  const d7 = decide({ quota: q7, lastFetch: '2026-12-01T16:21:00Z', now, players: 7 });
  assert.equal(d7.interval, 50); // 12 hämtningar på 600 min
  assert.equal(d7.run, false);
  assert.equal(decide({ quota: q7, lastFetch: '2026-12-01T16:59:00Z', now, players: 7, force: true }).run, true);
  assert.equal(decide({ quota: { ...q7, used: 2995 }, now, players: 7, force: true }).run, false);
  assert.equal(decide({ quota: q5, now: '2026-12-01T09:00:00Z', players: 5 }).run, false); // 10:00, utanför speltid
});

test('en körning hämtar alla, räknar anrop och tål att en spelare felar', async () => {
  const players = [{ ubisoft: 'A', platform: 'uplay', nick: 'a' }, { ubisoft: 'B', platform: 'uplay', nick: 'b' }];
  const provider = {
    async getProfile(p) {
      if (p.ubisoft === 'B') throw new Error('500');
      return { snapshot: snap(), history: parseRankHistory(H([['2026-12-10T20:00:00Z', 1000]])) };
    },
  };
  const r = await runOnce({ state: { v: 1, matches: [1] }, players, provider, now: '2026-12-10T19:00:00Z', force: true });
  assert.equal(r.fetched, true);
  assert.equal(r.calls, 2);
  assert.equal(r.state.quota.used, 2);
  assert.equal(r.state.players['uplay:a'].matches.length, 1);
  assert.equal(r.state.players['uplay:b'], undefined);
  assert.equal(r.state.matches, undefined); // gamla formatet borta
  // Direkt efteråt, utan knapp: för tidigt.
  const r2 = await runOnce({ state: r.state, players, provider, now: '2026-12-10T19:10:00Z' });
  assert.equal(r2.fetched, false);
  assert.equal(r2.calls, 0);
});
