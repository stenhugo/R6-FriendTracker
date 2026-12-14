// Själva logiken: jämför nya ögonblicksbilder med förra gången och avgör vilka
// på whitelisten som spelat samma match(er). Minst 2 (minPlayers) krävs för att
// det ska räknas. Ren funktion utan nätverk, så den går att testa.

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
 * @param {{ graceRuns?: number, minPlayers?: number }} opts
 * @returns {{ state: object, event: string }}
 */
export function step(state, players, snapshots, now, opts = {}) {
  const graceRuns = opts.graceRuns ?? 3;
  const minPlayers = Math.max(1, opts.minPlayers ?? 2);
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

  const played = ids.filter((id) => deltas[id].matches > 0);
  if (!played.length) return { state: s, event: 'idle' };

  // Vänta tills ingenting har ändrats under en hel körning. Då har Ubisoft hunnit
  // uppdatera alla som var med, och vi vet vilka som spelade ihop.
  const fingerprint = JSON.stringify(played.map((id) => [id, deltas[id].boards]));
  const stable = s.pending && s.pending.fp === fingerprint;
  if (!stable && !(s.pending && s.pending.runs >= graceRuns)) {
    s.pending = { since: s.pending?.since ?? now, runs: (s.pending?.runs ?? 0) + 1, fp: fingerprint };
    s.lastEvent = { at: now, type: 'waiting' };
    s.updatedAt = now;
    return { state: s, event: 'waiting' };
  }

  // Gruppera efter matchresultat per spelläge. De som har exakt samma resultat
  // spelade (med största sannolikhet) samma match(er) tillsammans.
  const groups = new Map();
  for (const id of played) {
    const key = outcomeKey(deltas[id]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(id);
  }

  let counted = 0;
  const seasonId = snapshots[played[0]].seasonId;
  for (const members of groups.values()) {
    if (members.length < minPlayers) continue; // spelade på egen hand
    const first = deltas[members[0]];
    for (const board of Object.keys(first.boards)) {
      const ref = first.boards[board];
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
      for (const id of members) {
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
      counted++;
    }
  }
  s.sessions = s.sessions.slice(0, MAX_SESSIONS);
  return rebaseline(counted ? 'counted' : 'discarded');
}
