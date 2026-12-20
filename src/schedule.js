// När och vilka trackern kollar.
//
// Var 20:e minut mellan 18 och 03 kollas tre spelare: de fasta (Gustav och Jonte) plus en till,
// en ny i tur och ordning varje gång. Har någon av dem spelat hämtas alla andra också.
// Uppdatera-knappen hämtar alla direkt, när som helst.
//
// Arenyzes gratisplan ger 3 000 anrop i månaden (ett anrop per spelare och hämtning). En del av
// kvoten sparas till knappen, och resten delas jämnt på månadens dagar. Är dagens del slut hoppas
// schemat över tills nästa dag. Rankade matcher går ändå inte förlorade: Arenyze ger alltid de
// senaste ~20, så de kommer med nästa gång.

/** Timmen (0–23) i en given tidszon. */
export function localHour(nowIso, timeZone = 'Europe/Stockholm') {
  const h = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(new Date(nowIso));
  return Number(h);
}

function localDay(nowIso, timeZone) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(nowIso));
}

function parseHours(spec = '16-2') {
  if (!spec || !spec.trim()) return [[0, 24]];
  return spec.split(',').map((part) => {
    const m = part.trim().match(/^(\d{1,2})\s*-\s*(\d{1,2})$/);
    if (!m) throw new Error(`Ogiltigt ACTIVE_HOURS-intervall: "${part}". Skriv t.ex. 16-2.`);
    return [Number(m[1]), Number(m[2])];
  });
}

/** "16-2" = 16:00–02:00 (över midnatt). "0-24" = dygnet runt. Flera: "12-14,18-1". */
export function inActiveHours(nowIso, spec = '18-3', timeZone = 'Europe/Stockholm') {
  const h = localHour(nowIso, timeZone);
  return parseHours(spec).some(([start, end]) => {
    if (start === end || (start === 0 && end === 24)) return true;
    return start < end ? h >= start && h < end : h >= start || h < end;
  });
}

/** Antal aktiva minuter per dygn. */
export function activeMinutes(spec = '16-2') {
  return parseHours(spec).reduce((sum, [s, e]) => sum + (s === e ? 24 : ((e - s + 24) % 24 || 24)) * 60, 0);
}

function daysLeftInMonth(day) {
  const [y, m, d] = day.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return last - d + 1;
}

/** Nollställer räknarna vid nytt dygn/ny månad och räknar ut dagens budget. */
export function rollQuota(quota, nowIso, { limit = 3000, reserve = 0.05, timeZone = 'Europe/Stockholm' } = {}) {
  const day = localDay(nowIso, timeZone);
  const month = day.slice(0, 7);
  let q = quota ? { ...quota } : {};
  if (q.month !== month) q = { month, used: 0 };
  if (q.day !== day) {
    q.day = day;
    q.dayUsed = 0;
    q.dayBudget = Math.max(0, Math.floor((Math.floor(limit * (1 - reserve)) - q.used) / daysLeftInMonth(day)));
  }
  q.limit = limit;
  return q;
}

/** Ska den här körningen kolla? Returnerar { run, reason }. */
export function decide({ quota, lastCheck, now, force, probeCost, opts = {} }) {
  const { interval = 20, activeHours = '18-3', timeZone = 'Europe/Stockholm' } = opts;
  if (force) {
    if (quota.used >= quota.limit) return { run: false, reason: 'Månadens kvot är slut.' };
    return { run: true, reason: 'Uppdatera-knappen' };
  }
  if (!inActiveHours(now, activeHours, timeZone)) return { run: false, reason: 'Utanför speltid.' };
  if (lastCheck) {
    const mins = (new Date(now) - new Date(lastCheck)) / 60000;
    // Två minuters marginal: cron-job.org startar var 10:e minut och GitHub kan dröja lite.
    if (mins < interval - 2) return { run: false, reason: `Senaste kollen var för ${Math.round(mins)} min sedan.` };
  }
  if (quota.dayUsed + probeCost > quota.dayBudget) return { run: false, reason: 'Dagens del av kvoten är använd.' };
  return { run: true, reason: 'Schemat' };
}

/** Matchar ett namn i ALWAYS_CHECK mot smeknamn eller Ubisoft-namn (skiftlägesokänsligt). */
function matchesName(p, name) {
  const n = name.toLowerCase();
  return p.nick?.toLowerCase() === n || p.ubisoft?.toLowerCase() === n;
}

/**
 * Vilka som kollas den här körningen: de fasta plus `extra` till i tur och ordning.
 * Turordningen bestäms av klockan (var interval:e minut), så inget behöver sparas.
 */
export function pickProbes(players, now, { fixed = [], extra = 1, interval = 20 } = {}) {
  const fixedPlayers = players.filter((p) => fixed.some((n) => matchesName(p, n)));
  const rest = players.filter((p) => !fixedPlayers.includes(p));
  const slot = Math.floor(new Date(now).getTime() / (interval * 60_000));
  // Saknas någon av de fasta fylls platsen av en till i turordningen, så antalet blir detsamma.
  const count = extra + (fixed.length - fixedPlayers.length);
  const picked = [];
  for (let i = 0; i < Math.min(count, rest.length); i++) picked.push(rest[(slot * count + i) % rest.length]);
  return { probes: [...fixedPlayers, ...picked], fixedFound: fixedPlayers.length };
}
