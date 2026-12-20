// När ska trackern hämta? Var 40:e minut, eller direkt när någon trycker på Uppdatera.
// Arenyzes gratisplan ger 3 000 anrop i månaden och varje hämtning kostar ett anrop per spelare,
// så takten anpassas efter kvoten: räcker den inte till var 40:e minut under hela speltiden
// glesas hämtningarna ut jämnt i stället. 10 % av kvoten sparas till Uppdatera-knappen.
//
// Rankade matcher går inte förlorade om en hämtning hoppas över: Arenyze ger alltid de senaste
// ~20 matcherna, så de kommer med nästa gång.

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
export function inActiveHours(nowIso, spec = '16-2', timeZone = 'Europe/Stockholm') {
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
export function rollQuota(quota, nowIso, { limit = 3000, players, timeZone = 'Europe/Stockholm' }) {
  const day = localDay(nowIso, timeZone);
  const month = day.slice(0, 7);
  let q = quota ? { ...quota } : {};
  if (q.month !== month) q = { month, used: 0 };
  if (q.day !== day) {
    const forSchedule = Math.floor(limit * 0.9) - q.used;
    q.day = day;
    q.dayUsed = 0;
    q.dayBudget = Math.max(0, Math.floor(forSchedule / daysLeftInMonth(day)));
  }
  q.limit = limit;
  q.players = players;
  return q;
}

/**
 * Bestämmer om den här körningen ska hämta.
 * Returnerar { run: boolean, reason, interval } där interval är takten i minuter.
 */
export function decide({ quota, lastFetch, now, force, players, opts = {} }) {
  const { interval = 40, activeHours = '16-2', timeZone = 'Europe/Stockholm' } = opts;
  const cost = players;
  if (force) {
    if (quota.used + cost > quota.limit) return { run: false, reason: 'Månadens kvot är slut.' };
    return { run: true, reason: 'Uppdatera-knappen', interval };
  }
  const fetchesToday = Math.floor(quota.dayBudget / cost);
  const pace = fetchesToday > 0 ? Math.max(interval, Math.ceil(activeMinutes(activeHours) / fetchesToday)) : Infinity;
  if (!inActiveHours(now, activeHours, timeZone)) return { run: false, reason: 'Utanför speltid.', interval: pace };
  if (quota.dayUsed + cost > quota.dayBudget) return { run: false, reason: 'Dagens del av kvoten är använd.', interval: pace };
  if (lastFetch) {
    const mins = (new Date(now) - new Date(lastFetch)) / 60000;
    // Två minuters marginal: cron-job.org startar var 15:e minut och GitHub kan dröja lite.
    if (mins < pace - 2) return { run: false, reason: `Senaste hämtningen var för ${Math.round(mins)} min sedan.`, interval: pace };
  }
  return { run: true, reason: 'Schemat', interval: pace };
}
