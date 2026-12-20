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
const out = JSON.stringify({ topKeys: Object.keys(prof), history: shape(prof.history), seasons: shape(prof.seasons), meta: shape(prof.meta) });
for (let i = 0; i < out.length; i += 3500) console.log(`::notice title=probe${i / 3500}::${out.slice(i, i + 3500)}`);
// Tidsstämplar i historiken: avstånd mellan poster (minuter), visar om det är per match eller per dag.
const flat = JSON.stringify(prof.history ?? {});
const ts = [...flat.matchAll(/"(\d{4}-\d\d-\d\dT[\d:.]+Z?)"/g)].map((m) => m[1]).slice(0, 40);
console.log(`::notice title=probe-times::${ts.join(' ')}`);
