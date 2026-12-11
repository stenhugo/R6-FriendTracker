import test from 'node:test';
import assert from 'node:assert/strict';
import { step, emptyState, playerId } from '../src/detect.js';
import { encrypt, decrypt } from '../src/crypto.js';
import { normalizeProfile } from '../src/provider.js';
import { parsePlayers } from '../src/track.js';

const players = ['A', 'B', 'C', 'D', 'E'].map((n) => ({ ubisoft: n, platform: 'uplay', nick: n }));
const ids = players.map(playerId);

function snap(seasonId, ranked) {
  return { seasonId, boards: { ranked: { wins: 0, losses: 0, abandons: 0, kills: 0, deaths: 0, ...ranked } } };
}
function all(fn) {
  return Object.fromEntries(ids.map((id, i) => [id, fn(i)]));
}
function init() {
  return step(emptyState('t0'), players, all(() => snap(40, {})), 't0').state;
}

test('första körningen sätter bara en baslinje', () => {
  const r = step(emptyState('t0'), players, all(() => snap(40, {})), 't0');
  assert.equal(r.event, 'init');
  assert.equal(r.state.totals.matches, 0);
});

test('alla fem spelar samma match → räknas', () => {
  const r = step(init(), players, all((i) => snap(40, { wins: 1, kills: i + 1, deaths: 1 })), 't1');
  assert.equal(r.event, 'counted');
  assert.equal(r.state.totals.matches, 1);
  assert.equal(r.state.totals.wins, 1);
  assert.equal(r.state.totals.players[ids[2]].kills, 3);
  assert.equal(r.state.sessions.length, 1);
  assert.equal(r.state.pending, null);
});

test('bara en spelade → väntar, sedan kastas efter grace', () => {
  let s = init();
  const solo = all((i) => snap(40, i === 0 ? { wins: 1, kills: 5 } : {}));
  let r = step(s, players, solo, 't1', { graceRuns: 2 });
  assert.equal(r.event, 'waiting');
  r = step(r.state, players, solo, 't2', { graceRuns: 2 });
  assert.equal(r.event, 'waiting');
  r = step(r.state, players, solo, 't3', { graceRuns: 2 });
  assert.equal(r.event, 'discarded');
  assert.equal(r.state.totals.matches, 0);
  // Soloresultatet ska inte räknas in senare heller.
  const later = all((i) => snap(40, i === 0 ? { wins: 2, kills: 7 } : { wins: 1, kills: 2 }));
  r = step(r.state, players, later, 't4');
  assert.equal(r.event, 'counted');
  assert.equal(r.state.totals.players[ids[0]].kills, 2);
});

test('Ubisoft släpar för några → räknas när alla kommit ikapp', () => {
  let s = init();
  let r = step(s, players, all((i) => snap(40, i < 3 ? { wins: 1, kills: 2 } : {})), 't1');
  assert.equal(r.event, 'waiting');
  r = step(r.state, players, all(() => snap(40, { wins: 1, kills: 2 })), 't2');
  assert.equal(r.event, 'counted');
  assert.equal(r.state.totals.matches, 1);
});

test('olika resultat (en vann, en förlorade) → räknas inte', () => {
  const r = step(init(), players, all((i) => snap(40, i === 4 ? { losses: 1 } : { wins: 1 })), 't1');
  assert.equal(r.event, 'waiting');
  assert.equal(r.state.totals.matches, 0);
});

test('ny säsong → ny baslinje men totalen behålls', () => {
  let r = step(init(), players, all(() => snap(40, { wins: 1, kills: 3 })), 't1');
  r = step(r.state, players, all(() => snap(41, {})), 't2');
  assert.equal(r.event, 'season');
  assert.equal(r.state.totals.matches, 1);
  r = step(r.state, players, all(() => snap(41, { losses: 1, deaths: 1 })), 't3');
  assert.equal(r.event, 'counted');
  assert.equal(r.state.totals.matches, 2);
});

test('ingen spelade → idle och oförändrat', () => {
  const s = init();
  const r = step(s, players, all(() => snap(40, {})), 't1');
  assert.equal(r.event, 'idle');
  assert.deepEqual(r.state, s);
});

test('RP-förändring sparas per spelare och match, även när RP sjunker', () => {
  let s = step(emptyState('t0'), players, all(() => snap(40, { rp: 2500 })), 't0').state;
  const r = step(s, players, all((i) => snap(40, { losses: 1, kills: 2, deaths: 4, rp: 2500 - 20 - i })), 't1');
  assert.equal(r.event, 'counted');
  assert.equal(r.state.sessions[0].players[ids[0]].rpChange, -20);
  assert.equal(r.state.sessions[0].players[ids[3]].rp, 2477);
});

test('kryptering går fram och tillbaka och fel lösenord misslyckas', () => {
  const obj = { hej: 'å ä ö', n: [1, 2, 3] };
  const file = encrypt(obj, 'ett långt hemligt lösenord');
  assert.deepEqual(decrypt(file, 'ett långt hemligt lösenord'), obj);
  assert.throws(() => decrypt(file, 'fel'));
});

test('normalizeProfile väljer nyaste säsongen per tavla', () => {
  const profile = {
    stats: {
      platform_families_full_profiles: [{
        profile_id: 'x',
        board_ids_full_profiles: [
          { board_id: 'ranked', full_profiles: [
            { season_id: 39, profile: {}, season_statistics: { kills: 99, deaths: 9, match_outcomes: { wins: 9, losses: 9, abandons: 0 } } },
            { season_id: 40, profile: { rank_points: 2650, rank: 17 }, season_statistics: { kills: 10, deaths: 5, match_outcomes: { wins: 2, losses: 1, abandons: 0 } } },
          ] },
          { board_id: 'standard', full_profiles: [
            { season_id: 40, profile: { kills: 4, deaths: 2, wins: 1, losses: 0, abandon: 0 } },
          ] },
        ],
      }],
    },
  };
  const n = normalizeProfile(profile);
  assert.equal(n.seasonId, 40);
  assert.deepEqual(n.boards.ranked, { wins: 2, losses: 1, abandons: 0, kills: 10, deaths: 5, rp: 2650, rank: 17 });
  assert.equal(n.boards.standard.kills, 4);
  assert.deepEqual(Object.keys(normalizeProfile(profile, ['ranked']).boards), ['ranked']);
});

test('parsePlayers klarar både JSON och enkelt format', () => {
  assert.deepEqual(parsePlayers('Kalle:KalleR6, Olle'), [
    { ubisoft: 'KalleR6', platform: 'uplay', nick: 'Kalle' },
    { ubisoft: 'Olle', platform: 'uplay', nick: 'Olle' },
  ]);
  assert.equal(parsePlayers('[{"ubisoft":"X","platform":"psn"}]')[0].platform, 'psn');
});
