// Sparsam hämtning, för att hålla sig inom Arenyzes gratiskvot (3 000 anrop/månad).
//
// - Utanför speltiderna görs inga anrop alls.
// - Under speltiderna kollas EN spelare per körning, en ny i tur och ordning.
//   Har den spelaren spelat sedan förra gången hämtas alla, och matchlogiken körs.
// - Medan trackern väntar på att avgöra en match hämtas alla varje körning,
//   oavsett tid, tills matchen är avgjord.
import { step, playerId } from './detect.js';

/** Timmen (0–23) i en given tidszon. */
export function localHour(nowIso, timeZone = 'Europe/Stockholm') {
  const h = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(new Date(nowIso));
  return Number(h);
}

/**
 * "16-2" = från 16:00 till 02:00 (över midnatt). "0-24" = dygnet runt.
 * Flera intervall separeras med komma: "12-14,18-1".
 */
export function inActiveHours(nowIso, spec = '16-2', timeZone = 'Europe/Stockholm') {
  if (!spec || !spec.trim()) return true;
  const h = localHour(nowIso, timeZone);
  return spec.split(',').some((part) => {
    const m = part.trim().match(/^(\d{1,2})\s*-\s*(\d{1,2})$/);
    if (!m) throw new Error(`Ogiltigt ACTIVE_HOURS-intervall: "${part}". Skriv t.ex. 16-2.`);
    const start = Number(m[1]);
    const end = Number(m[2]);
    if (start === end || (start === 0 && end === 24)) return true;
    return start < end ? h >= start && h < end : h >= start || h < end;
  });
}

/** Vilken spelare som ska kollas den här körningen. Bestäms av klockan, så inget behöver sparas. */
export function probeIndex(nowIso, count, intervalMinutes = 15) {
  const slot = Math.floor(new Date(nowIso).getTime() / (intervalMinutes * 60_000));
  return ((slot % count) + count) % count;
}

/** Har spelaren spelat något sedan baslinjen? */
export function hasPlayed(snapshot, baseline) {
  if (!baseline) return true;
  if (snapshot.seasonId !== baseline.seasonId) return true;
  const ids = new Set([...Object.keys(snapshot.boards), ...Object.keys(baseline.boards)]);
  for (const b of ids) {
    const a = snapshot.boards[b] ?? {};
    const z = baseline.boards[b] ?? {};
    for (const f of ['wins', 'losses', 'abandons', 'kills', 'deaths']) {
      if ((a[f] ?? 0) !== (z[f] ?? 0)) return true;
    }
  }
  return false;
}

/**
 * En körning. Returnerar nytt tillstånd, händelse och hur många API-anrop som gjordes.
 * provider.getSnapshot(player) får kasta vid fel; då avbryts körningen utan ändringar.
 */
export async function runOnce({ state, players, provider, now, opts = {}, pauseMs = 0, log = () => {} }) {
  const ids = players.map(playerId);
  let calls = 0;
  const fetchOne = async (p) => {
    calls++;
    const snap = await provider.getSnapshot(p);
    if (pauseMs) await new Promise((r) => setTimeout(r, pauseMs));
    return snap;
  };

  const whitelistChanged = ids.length !== Object.keys(state.baseline ?? {}).length || ids.some((id) => !state.baseline[id]);
  const mustFetchAll = whitelistChanged || !!state.pending;

  if (!mustFetchAll && !inActiveHours(now, opts.activeHours, opts.timeZone)) {
    return { state, event: 'offhours', calls };
  }

  const snapshots = {};

  // Ubisoft direkt: alla hämtas i ett anrop, så ingen turordning behövs.
  if (provider.batch) {
    const before = provider.calls ?? 0;
    const list = await provider.getSnapshots(players);
    list.forEach((snap, i) => { snapshots[ids[i]] = snap; });
    calls += (provider.calls ?? before) - before;
    const { state: next, event } = step(state, players, snapshots, now, opts);
    return { state: next, event, calls };
  }

  if (!mustFetchAll) {
    const i = probeIndex(now, players.length, opts.intervalMinutes);
    const p = players[i];
    snapshots[ids[i]] = await fetchOne(p);
    const sn = snapshots[ids[i]];
    const total = (x) => Object.values(x?.boards ?? {}).reduce((a, b) => a + (b.wins ?? 0) + (b.losses ?? 0) + (b.abandons ?? 0), 0);
    log(`Spelare ${i + 1} av ${players.length}: ${total(sn)} matcher i säsongen (vid startpunkten ${total(state.baseline[ids[i]])}), Ubisoft uppdaterade senast ${sn.updatedAt ?? 'okänt'}.`);
    if (!hasPlayed(snapshots[ids[i]], state.baseline[ids[i]])) {
      log(`Kollade spelare ${i + 1} av ${players.length}: inget nytt.`);
      return { state, event: 'idle', calls };
    }
    log(`Spelare ${i + 1} av ${players.length} har spelat. Hämtar resten.`);
  }

  for (let i = 0; i < players.length; i++) {
    if (!snapshots[ids[i]]) snapshots[ids[i]] = await fetchOne(players[i]);
  }

  const { state: next, event } = step(state, players, snapshots, now, opts);
  return { state: next, event, calls };
}
