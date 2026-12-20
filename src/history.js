// Matchhistorik per spelare, byggd från Arenyze.
//
// Arenyzes profilsvar innehåller spelarens senaste ~20 rankade matcher (tid + RP efter matchen).
// Den listan slås ihop med det vi redan sparat, så historiken växer över tid och inget går förlorat
// även om trackern missar en körning eller Arenyze svarar med gammal cache.
//
// Övriga spellägen (unranked, quick match m.m.) finns inte per match. För dem jämförs säsongs-
// statistiken med förra hämtningen, och skillnaden sparas som ett "pass" (t.ex. 2 V, 1 F, 14/11).

export const RANKED = 'ranked';
// Större RP-hopp än så här mellan två matcher tolkas som säsongsbyte, inte en match.
export const MAX_RP_STEP = 150;

export function playerId(p) {
  return `${p.platform ?? 'uplay'}:${String(p.ubisoft).toLowerCase()}`;
}

export function emptyState() {
  return { v: 2, players: {}, lastFetch: null, quota: null };
}

/** Plockar ut [{ t, rp, rank }] (äldst först) ur Arenyzes profilsvar. */
export function parseRankHistory(profile) {
  const raw = profile?.history?.data?.history?.data ?? profile?.history?.history?.data ?? [];
  const out = [];
  for (const entry of Array.isArray(raw) ? raw : []) {
    const [time, info] = Array.isArray(entry) ? entry : [entry?.date ?? entry?.t, entry];
    const t = toIso(time);
    const rp = Number(info?.value);
    if (!t || !Number.isFinite(rp)) continue;
    out.push({ t, rp, rank: info?.metadata?.rank ?? null });
  }
  return out.sort((a, b) => a.t.localeCompare(b.t));
}

function toIso(v) {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

const games = (b) => (b?.wins ?? 0) + (b?.losses ?? 0) + (b?.abandons ?? 0);

/** Räknar om RP-förändring och resultat för hela listan (sorterad). */
export function recompute(matches) {
  const list = [...matches].sort((a, b) => a.t.localeCompare(b.t));
  for (let i = 0; i < list.length; i++) {
    const prev = list[i - 1];
    const delta = prev ? list[i].rp - prev.rp : null;
    const ok = delta != null && Math.abs(delta) <= MAX_RP_STEP;
    list[i].delta = ok ? delta : null;
    list[i].result = ok ? (delta > 0 ? 'W' : delta < 0 ? 'L' : null) : null;
  }
  return list;
}

const SAME_FIELDS = ['wins', 'losses', 'abandons', 'kills', 'deaths'];

/** Har spelaren något nytt jämfört med det som är sparat? (ny rankad match eller ändrad statistik) */
export function hasNew(prev, { history = [], snapshot }) {
  if (!prev?.last) return true;
  const known = new Set((prev.matches ?? []).map((m) => m.t));
  if (history.some((h) => !known.has(h.t))) return true;
  if (!snapshot) return false;
  if (snapshot.seasonId !== prev.last.seasonId) return true;
  const ids = new Set([...Object.keys(snapshot.boards ?? {}), ...Object.keys(prev.last.boards ?? {})]);
  for (const b of ids) {
    const a = snapshot.boards?.[b] ?? {};
    const z = prev.last.boards?.[b] ?? {};
    if (SAME_FIELDS.some((f) => (a[f] ?? 0) !== (z[f] ?? 0))) return true;
  }
  return false;
}

const round2 = (x) => Math.round(x * 100) / 100;

/**
 * Slår ihop en ny hämtning med det som redan finns för spelaren.
 * snapshot: normaliserad säsongsstatistik { seasonId, boards: { ranked: {wins, losses, abandons, kills, deaths, rp}, ... } }
 * history: [{ t, rp, rank }] från parseRankHistory
 * from: när spelaren senast kollades (start på tidsfönstret för pass i övriga lägen)
 *
 * K/D per rankad match: skillnaden i säsongens kills/deaths sedan förra ögonblicksbilden.
 * Är det en ny match är värdet exakt. Är det flera fördelas det jämnt (est: true = gissning).
 */
export function mergePlayer(prev, { history, snapshot, now, nick, from = null }) {
  const p = prev ?? { matches: [], other: [], last: null, lastAt: null };
  if (prev && !hasNew(prev, { history, snapshot })) return { ...prev, nick: nick ?? prev.nick, newMatches: 0, changed: false };

  const byTime = new Map(p.matches.map((m) => [m.t, { ...m }]));
  const added = [];
  for (const h of history) {
    const cur = byTime.get(h.t);
    if (cur) {
      if (h.rank && !cur.rank) cur.rank = h.rank;
      continue;
    }
    const m = { t: h.t, rp: h.rp, rank: h.rank };
    byTime.set(h.t, m);
    added.push(m);
  }
  const matches = recompute([...byTime.values()]);

  const other = [...(p.other ?? [])];
  const last = p.last;
  const sameSeason = last && snapshot && last.seasonId === snapshot.seasonId;
  if (sameSeason) {
    const r0 = last.boards?.[RANKED];
    const r1 = snapshot.boards?.[RANKED];
    const dGames = r0 && r1 ? games(r1) - games(r0) : 0;
    if (dGames > 0 && added.length > 0) {
      const dk = r1.kills - r0.kills;
      const dd = r1.deaths - r0.deaths;
      if (dk >= 0 && dd >= 0) {
        // Fler spelade matcher än nya i historiken (t.ex. avbrutna): dela på det större antalet.
        const n = Math.max(dGames, added.length);
        for (const a of added) {
          const m = matches.find((x) => x.t === a.t);
          if (n === 1) { m.k = dk; m.d = dd; }
          else { m.k = round2(dk / n); m.d = round2(dd / n); m.est = n; }
        }
      }
    }
    // Övriga lägen: skillnaden sedan förra kollen blir ett pass.
    for (const [board, b1] of Object.entries(snapshot.boards ?? {})) {
      if (board === RANKED) continue;
      const b0 = last.boards?.[board] ?? { wins: 0, losses: 0, abandons: 0, kills: 0, deaths: 0 };
      const d = {
        w: b1.wins - (b0.wins ?? 0),
        l: b1.losses - (b0.losses ?? 0),
        a: b1.abandons - (b0.abandons ?? 0),
        k: b1.kills - (b0.kills ?? 0),
        d: b1.deaths - (b0.deaths ?? 0),
      };
      if (Object.values(d).some((x) => x < 0)) continue; // nollställd statistik, hoppa över
      if (d.w + d.l + d.a === 0) continue;
      other.push({ board, from: from ?? p.lastAt, to: now, ...d });
    }
  }

  const ranked = snapshot?.boards?.[RANKED];
  const lastMatch = matches[matches.length - 1];
  return {
    nick: nick ?? p.nick,
    matches,
    other,
    current: {
      rp: ranked?.rp ?? lastMatch?.rp ?? null,
      rank: lastMatch?.rank ?? null,
      season: snapshot?.seasonId ?? null,
      boards: snapshot?.boards ?? {},
    },
    // Behåll förra ögonblicksbilden om den nya saknas (t.ex. fel hos Arenyze).
    last: snapshot ?? p.last,
    lastAt: snapshot ? now : p.lastAt,
    newMatches: added.length,
    changed: true,
  };
}
