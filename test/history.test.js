import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRankHistory, mergePlayer, recompute, hasNew } from '../src/history.js';
import { rollQuota, decide, inActiveHours, pickProbes } from '../src/schedule.js';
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

test('K/D: exakt för en ny match, fördelad (gissning) för flera', () => {
  let p = mergePlayer(null, { history: parseRankHistory(H([['2026-12-10T20:00:00Z', 1000]])), snapshot: snap({ wins: 5, kills: 50, deaths: 40 }), now: 't1' });
  p = mergePlayer(p, { history: parseRankHistory(H([['2026-12-10T20:00:00Z', 1000], ['2026-12-10T20:30:00Z', 1022]])), snapshot: snap({ wins: 6, kills: 58, deaths: 43 }), now: 't2' });
  assert.equal(p.matches[1].k, 8);
  assert.equal(p.matches[1].d, 3);
  assert.equal(p.matches[1].est, undefined);
  // Tre nya på en gång (t.ex. spelade före 18): 21 kills och 15 deaths delas på 3.
  p = mergePlayer(p, {
    history: parseRankHistory(H([['2026-12-11T12:00:00Z', 1040], ['2026-12-11T12:30:00Z', 1020], ['2026-12-11T13:00:00Z', 1041]])),
    snapshot: snap({ wins: 8, losses: 1, kills: 79, deaths: 58 }),
    now: 't3',
  });
  assert.deepEqual(p.matches.slice(2).map((m) => [m.k, m.d, m.est]), [[7, 5, 3], [7, 5, 3], [7, 5, 3]]);
  assert.equal(p.matches[1].est, undefined); // gamla exakta orörda
});

test('inget nytt: spelaren lämnas orörd', () => {
  const h = parseRankHistory(H([['2026-12-10T20:00:00Z', 1000]]));
  const p = mergePlayer(null, { history: h, snapshot: snap({ wins: 1 }), now: 't1' });
  assert.equal(hasNew(p, { history: h, snapshot: snap({ wins: 1 }) }), false);
  assert.equal(hasNew(p, { history: h, snapshot: snap({ wins: 1, kills: 3 }) }), true);
  const same = mergePlayer(p, { history: h, snapshot: snap({ wins: 1 }), now: 't2' });
  assert.equal(same.changed, false);
  assert.equal(same.lastAt, 't1');
});

test('övriga lägen sparas som pass', () => {
  let p = mergePlayer(null, { history: [], snapshot: snap({}, { wins: 2, kills: 10, deaths: 10 }), now: 't1' });
  p = mergePlayer(p, { history: [], snapshot: snap({}, { wins: 4, losses: 1, kills: 30, deaths: 20 }), now: 't2' });
  assert.deepEqual(p.other, [{ board: 'standard', from: 't1', to: 't2', w: 2, l: 1, a: 0, k: 20, d: 10 }]);
  // Ingen ändring: inget nytt pass.
  p = mergePlayer(p, { history: [], snapshot: snap({}, { wins: 4, losses: 1, kills: 30, deaths: 20 }), now: 't3' });
  assert.equal(p.other.length, 1);
});

test('speltid 18-03 och vilka som kollas', () => {
  assert.equal(inActiveHours('2026-12-14T16:59:00Z', '18-3'), false); // 17:59 Sthlm
  assert.equal(inActiveHours('2026-12-14T17:00:00Z', '18-3'), true); // 18:00
  assert.equal(inActiveHours('2026-12-14T01:59:00Z', '18-3'), true); // 02:59
  assert.equal(inActiveHours('2026-12-14T02:00:00Z', '18-3'), false); // 03:00
  const players = ['Gustav', 'Jonte', 'C', 'D', 'E', 'F', 'G'].map((n) => ({ ubisoft: n + 'X', nick: n }));
  const thirds = [];
  for (let i = 0; i < 6; i++) {
    const { probes, fixedFound } = pickProbes(players, new Date(Date.UTC(2026, 11, 14, 18, i * 20)).toISOString(), { fixed: ['gustav', 'JONTE'] });
    assert.equal(fixedFound, 2);
    assert.deepEqual(probes.slice(0, 2).map((p) => p.nick), ['Gustav', 'Jonte']);
    thirds.push(probes[2].nick);
  }
  assert.equal(new Set(thirds.slice(0, 5)).size, 5); // en ny tredje varje gång
  // Stavas en fast spelare fel blir det ändå 3 kollade.
  assert.equal(pickProbes(players, '2026-12-14T18:00:00Z', { fixed: ['Gustav', 'Jonathan'] }).probes.length, 3);
});

test('kvoten och tidsgränsen', () => {
  const now = '2026-12-01T18:00:00Z';
  const q = rollQuota(null, now, { limit: 3000 });
  assert.equal(q.dayBudget, 91); // 2850 / 31
  assert.equal(decide({ quota: q, lastCheck: '2026-12-01T17:45:00Z', now, probeCost: 3 }).run, false); // 15 min sedan
  assert.equal(decide({ quota: q, lastCheck: '2026-12-01T17:40:00Z', now, probeCost: 3 }).run, true);
  assert.equal(decide({ quota: { ...q, dayUsed: 90 }, now, probeCost: 3 }).run, false);
  assert.equal(decide({ quota: { ...q, dayUsed: 90 }, now, probeCost: 3, force: true }).run, true);
  assert.equal(decide({ quota: q, now: '2026-12-01T12:00:00Z', probeCost: 3 }).run, false); // 13:00
});

const seven = ['Gustav', 'Jonte', 'C', 'D', 'E', 'F', 'G'].map((n) => ({ ubisoft: n + 'X', platform: 'uplay', nick: n }));
const prov = (table) => {
  const p = { calls: [], async getProfile(pl) { p.calls.push(pl.nick); const t = table[pl.nick] ?? 0; return { snapshot: snap({ wins: t, kills: t * 7, deaths: t * 5 }), history: parseRankHistory(H(Array.from({ length: t }, (_, i) => [`2026-12-10T1${i}:00:00Z`, 1000 + i * 20]))) }; } };
  return p;
};

test('3 kollas; har någon spelat hämtas resten', async () => {
  const now = '2026-12-10T19:00:00Z';
  // Första gången: inget sparat = allt är nytt, alla hämtas.
  let r = await runOnce({ state: null, cache: null, players: seven, provider: prov({}), now });
  assert.equal(r.calls, 7);
  // Ingen har spelat: bara 3 anrop, och datan ändras inte.
  const p2 = prov({});
  const r2 = await runOnce({ state: r.state, cache: r.cache, players: seven, provider: p2, now: '2026-12-10T19:20:00Z' });
  assert.equal(r2.calls, 3);
  assert.equal(r2.changed, false);
  assert.deepEqual(p2.calls.slice(0, 2), ['Gustav', 'Jonte']);
  // Jonte har spelat 2 matcher: alla hämtas, och hans K/D fördelas på 2.
  const p3 = prov({ Jonte: 2 });
  const r3 = await runOnce({ state: r2.state, cache: r2.cache, players: seven, provider: p3, now: '2026-12-10T19:40:00Z' });
  assert.equal(r3.calls, 7);
  assert.equal(r3.changed, true);
  const j = r3.state.players['uplay:jontex'].matches;
  assert.deepEqual(j.map((m) => [m.k, m.d, m.est]), [[7, 5, 2], [7, 5, 2]]);
  assert.equal(r3.cache.quota.used, 17);
});

test('Uppdatera-knappen hämtar alla direkt', async () => {
  const r = await runOnce({ state: null, cache: { lastCheck: '2026-12-10T12:59:00Z' }, players: seven, provider: prov({}), now: '2026-12-10T13:00:00Z', force: true });
  assert.equal(r.calls, 7);
});
