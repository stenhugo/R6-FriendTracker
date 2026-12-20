// Engångskontroll: visar bara STRUKTUREN på Arenyzes profilsvar (inga namn, inga värden utom tider och antal).
import r6pkg from 'r6-data.js';
import { parsePlayers } from './track.js';
const { R6Client } = r6pkg;
const players = parsePlayers(process.env.PLAYERS);
const p = players[0];
const client = new R6Client({ apiKey: process.env.R6_API_KEY });
const prof = await client.players.getProfile({ nameOnPlatform: p.ubisoft, platformType: p.platform, platform_families: 'pc' });
const names = players.map((x) => x.ubisoft);
function shape(v, depth = 0) {
  if (depth > 6) return '…';
  if (Array.isArray(v)) return v.length ? [`len=${v.length}`, shape(v[0], depth + 1), ...(v.length > 1 ? [shape(v[1], depth + 1)] : [])] : [];
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).slice(0, 30).map(([k, x]) => [k, shape(x, depth + 1)]));
  if (typeof v === 'string') {
    if (/^\d{4}-\d\d-\d\dT/.test(v)) return `date:${v}`;
    if (names.some((n) => v.includes(n))) return 'str:<namn>';
    return `str(${v.length})`;
  }
  if (typeof v === 'number') return `num:${v > 1e9 ? v : (Number.isInteger(v) ? 'int' : 'float')}`;
  return typeof v;
}
const cacheOf = (b) => b && b._cache ? JSON.stringify(b._cache) : 'ingen';
const ut = [...JSON.stringify(prof.stats ?? {}).matchAll(/"update_time":"([^"]+)"/g)].map((m) => m[1]);
const hist = prof.history?.data?.history?.data ?? [];
console.log(`::notice title=cache::stats=${cacheOf(prof.stats)} seasons=${cacheOf(prof.seasons)} history=${cacheOf(prof.history)} meta=${JSON.stringify(prof.meta).split(p.ubisoft).join('x')} update_time=${[...new Set(ut)].join(',')}`);
console.log(`::notice title=histtimes::${hist.map((h) => h[0].slice(0, 16)).join(' ')}`);
// körning 2 (efter 20 s): har cachen fyllts på?
await new Promise((r) => setTimeout(r, 20000));
const prof2 = await client.players.getProfile({ nameOnPlatform: p.ubisoft, platformType: p.platform, platform_families: 'pc' });
console.log(`::notice title=cache2::stats=${cacheOf(prof2.stats)} history=${cacheOf(prof2.history)} seasons=${cacheOf(prof2.seasons)}`);
