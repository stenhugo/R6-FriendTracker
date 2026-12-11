// Själva logiken: jämför nya ögonblicksbilder med förra gången och avgör om alla
// på whitelisten har spelat samma match(er). Ren funktion utan nätverk, så den går att testa.

const FIELDS = ['wins', 'losses', 'abandons', 'kills', 'deaths'];
const MAX_SESSIONS = 500;

export function playerId(p) {
  return `${p.platform ?? 'uplay'}:${String(p.ubisoft).toLowerCase()}`;
}

export function emptyState(now) {
  return {
    version: 1,
    createdAt: now,
    updatedAt: now,
    players: [],
    baseline: {},
    pending: null,
    totals: emptyTotals(),
    sessions: [],
    lastEvent: null,
  };
}

function emptyTotals() {
  return { matches: 0, wins: 0, losses: 0, abandons: 0, players: {} };
}

function zero() {
  return { wins: 0, losses: 0, abandons: 0, kills: 0, deaths: 0 };
}

function boardDelta(cur = zero(), base = zero()) {
  const d = {};
  for (const f of FIELDS) d[f] = (cur[f] ?? 0) - (base[f] ?? 0);
  // RP kan gå både upp och ner, så den räknas inte som "negativ" ändring.
  d.rp = cur.rp != null && base.rp != null ? cur.rp - base.rp : null;
  d.rpNow = cur.rp ?? null;
  return d;
}

function playerDelta(cur, base) {
  const ids = new Set([...Object.keys(cur.boards), ...Object.keys(base.boards)]);
  const boards = {};
  let matches = 0;
  let negative = false;
  for (const id of ids) {
    const d = boardDelta(cur.boards[id], base.boards[id]);
    if (FIELDS.some((f) => d[f] < 0)) negative = true;
    const m = d.wins + d.losses + d.abandons;
    if (m > 0) {
      boards[id] = { ...d, matches: m };
      matches += m;
    }
  }
  return { boards, matches, negative };
}

// Matchresultat per spelläge. Alla fem måste ha exakt samma för att det ska räknas som samma match.
function outcomeKey(delta) {
  return JSON.stringify(
    Object.keys(delta.boards)
      .sort()
      .map((b) => [b, delta.boards[b].wins, delta.boards[b].losses, delta.boards[b].abandons]),
  );
}

/**
 * @param {object} state       tidigare tillstånd (eller emptyState)
 * @param {Array}  players     whitelist: [{ ubisoft, platform, nick }]
 * @param {object} snapshots   { [playerId]: { seasonId, boards } }
 * @param {string} now         ISO-tid
 * @param {{ graceRuns?: number }} opts
 * @returns {{ state: object, event: string }}
 */
export function step(state, players, snapshots, now, opts = {}) {
  const graceRuns = opts.graceRuns ?? 3;
  const s = structuredClone(state);
  const ids = players.map(playerId);

  s.players = players.map((p) => ({
    id: playerId(p),
    ubisoft: p.ubisoft,
    platform: p.platform ?? 'uplay',
    nick: p.nick || p.ubisoft,
  }));

  const rebaseline = (event) => {
    s.baseline = {};
    for (const id of ids) s.baseline[id] = snapshots[id];
    s.pending = null;
    s.lastEvent = { at: now, type: event };
    s.updatedAt = now;
    return { state: s, event };
  };

  // Ny eller ändrad whitelist: börja om från nu.
  const sameWhitelist = ids.length === Object.keys(s.baseline).length && ids.every((id) => s.baseline[id]);
  if (!sameWhitelist) return rebaseline('init');

  // Ny säsong: Ubisoft nollställer säsongsstatistiken.
  if (ids.some((id) => snapshots[id].seasonId !== s.baseline[id].seasonId)) return rebaseline('season');

  const deltas = {};
  for (const id of ids) deltas[id] = playerDelta(snapshots[id], s.baseline[id]);

  // Något har räknats ner, t.ex. rättad data hos Ubisoft. Börja om.
  if (ids.some((id) => deltas[id].negative)) return rebaseline('reset');

  const anyPlayed = ids.some((id) => deltas[id].matches > 0);
  if (!anyPlayed) return { state: s, event: 'idle' };

  const allPlayed = ids.every((id) => deltas[id].matches > 0);
  const firstKey = outcomeKey(deltas[ids[0]]);
  const sameOutcome = ids.every((id) => outcomeKey(deltas[id]) === firstKey);

  if (allPlayed && sameOutcome) {
    const seasonId = snapshots[ids[0]].seasonId;
    for (const board of Object.keys(deltas[ids[0]].boards)) {
      const ref = deltas[ids[0]].boards[board];
      const session = {
        at: now,
        seasonId,
        board,
        matches: ref.matches,
        wins: ref.wins,
        losses: ref.losses,
        abandons: ref.abandons,
        players: {},
      };
      for (const id of ids) {
        const d = deltas[id].boards[board];
        session.players[id] = { kills: d.kills, deaths: d.deaths };
        if (d.rpNow != null && d.rpNow > 0) {
          session.players[id].rp = d.rpNow;
          if (d.rp != null) session.players[id].rpChange = d.rp;
        }
        const t = (s.totals.players[id] ??= { kills: 0, deaths: 0 });
        t.kills += d.kills;
        t.deaths += d.deaths;
      }
      s.totals.matches += ref.matches;
      s.totals.wins += ref.wins;
      s.totals.losses += ref.losses;
      s.totals.abandons += ref.abandons;
      s.sessions.unshift(session);
    }
    s.sessions = s.sessions.slice(0, MAX_SESSIONS);
    return rebaseline('counted');
  }

  // Alla har inte uppdaterats ännu (Ubisoft kan släpa några minuter) – vänta lite.
  if (!s.pending) {
    s.pending = { since: now, runs: 1 };
  } else if (s.pending.runs < graceRuns) {
    s.pending.runs += 1;
  } else {
    // Matchade aldrig ihop: någon spelade på egen hand. Räkna inte, börja om.
    return rebaseline('discarded');
  }
  s.lastEvent = { at: now, type: 'waiting' };
  s.updatedAt = now;
  return { state: s, event: 'waiting' };
}
