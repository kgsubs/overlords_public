import { nyDayKey } from './ledger.mjs';
import { PROVIDERS } from './config.mjs';

const TZ = 'America/New_York';
const fmt = new Intl.DateTimeFormat('en-US', {
  timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric',
  hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
});

// "Fri Nov 6, 2:00 PM EST"
export function formatET(iso) {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  const p = Object.fromEntries(fmt.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return `${p.weekday} ${p.month} ${p.day}, ${p.hour}:${p.minute} ${p.dayPeriod} ${p.timeZoneName}`;
}

const nyDay = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });

// Next renewal on or after today (New York calendar day), as "YYYY-MM-DD".
// Monthly plans: a date that has passed moves forward a month at a time, keeping its day
// (clamped to the month's last day, so Jan 31 renews Feb 28).
export function nextRenewal(anchor, nowMs) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(anchor || '');
  if (!m) return null;
  const today = nyDay.format(new Date(nowMs));
  let y = Number(m[1]), mo = Number(m[2]);
  const day = Number(m[3]);
  const iso = () => {
    const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    return `${y}-${String(mo).padStart(2, '0')}-${String(Math.min(day, last)).padStart(2, '0')}`;
  };
  for (let i = 0; i < 1200 && iso() < today; i++) {
    mo += 1;
    if (mo > 12) { mo = 1; y += 1; }
  }
  return iso();
}

export function remainingPercent(used) {
  return Math.round(Math.min(100, Math.max(0, 100 - used)));
}

export function remainingExact(used) {
  const used1 = Math.round(Math.min(100, Math.max(0, used)) * 10) / 10;
  return Math.round((100 - used1) * 10) / 10;
}

function computePace(used, resetsAt, windowHours, nowMs) {
  if (windowHours !== 168 || !resetsAt) return null;
  const remMs = Date.parse(resetsAt) - nowMs;
  if (!Number.isFinite(remMs) || remMs <= 0 || remMs > windowHours * 3600e3) return null;
  const totalMs = windowHours * 3600e3;
  const elapsed = Math.min(1, Math.max(0, 1 - remMs / totalMs));
  const elapsedPercent = Math.round(elapsed * 100);
  const projected = elapsed >= 1 / 7 ? used / elapsed : null;
  const state = projected === null ? null : projected > 105 ? 'fast' : projected >= 80 ? 'on_pace' : 'under';
  return { elapsed_percent: elapsedPercent, projected_used_percent: projected, state };
}

function computeDelta24h(hist, nowMs) {
  if (!Array.isArray(hist)) return null;
  const pts = hist.filter((p) => p[0] >= nowMs - 86400e3 && p[0] <= nowMs);
  if (pts.length < 2) return null;
  let inc = 0;
  let hw = pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    const v = pts[i][1];
    if (v < hw - 5) {
      hw = v;
    } else if (v > hw) {
      inc += v - hw;
      hw = v;
    }
  }
  return Math.round(inc * 10) / 10;
}

function computeSparkline(hist, nowMs) {
  if (!Array.isArray(hist)) return [];
  const pts = hist.filter((p) => p[0] >= nowMs - 7 * 86400e3 && p[0] <= nowMs);
  if (pts.length < 2) return [];
  const maxPts = 48;
  if (pts.length <= maxPts) return pts.map(([t, used]) => ({ t, used }));
  const out = [];
  for (let i = 0; i < maxPts; i++) {
    const idx = Math.round((i * (pts.length - 1)) / (maxPts - 1));
    out.push({ t: pts[idx][0], used: pts[idx][1] });
  }
  return out;
}

export function staleLimitMs(intervalSec) {
  return Math.max(3 * intervalSec * 1000, 15 * 60 * 1000);
}

// First match wins: unavailable, reset_passed, stale, current.
export function metricStatus(m, intervalSec, nowMs) {
  const good = m?.last_good;
  if (!good) return 'unavailable';
  if (good.resets_at && Date.parse(good.resets_at) <= nowMs) return 'reset_passed';
  if (m.last_attempt && m.last_attempt.ok === false) return 'stale';
  if (nowMs - Date.parse(good.observed_at) > staleLimitMs(intervalSec)) return 'stale';
  return 'current';
}

export function buildUsage(state, intervals, nowMs, daily = {}, cycles = {}) {
  const providers = [];
  for (const [pid, def] of Object.entries(PROVIDERS)) {
    const ps = state.providers[pid] || {};
    const interval = intervals[pid];
    const ids = def.metrics.map((m) => m.id);
    const metrics = ids.map((id, i) => {
      const m = state.metrics[id] || {};
      const status = metricStatus(m, interval, nowMs);
      const good = m.last_good;
      const hist = state.history?.[id];
      const windowHours = def.metrics[i].window_hours;
      let highestWeek = null;
      if (windowHours === 168) {
        const vals = [];
        if (good && status !== 'reset_passed' && typeof good.used_percent === 'number' && Number.isFinite(good.used_percent)) {
          vals.push(good.used_percent);
        }
        for (const c of Object.values(cycles[id] || {})) {
          if (typeof c?.peak === 'number' && Number.isFinite(c.peak)) vals.push(c.peak);
        }
        if (vals.length) highestWeek = Math.round(Math.max(...vals) * 10) / 10;
      }
      const entry = {
        id,
        label: good?.label || def.metrics[i].label,
        window_hours: windowHours,
        today_peak: daily[id]?.[nyDayKey(nowMs)]?.peak ?? null,
        highest_week: highestWeek,
        models: good?.models || '',
        status,
        reason: status === 'unavailable' || status === 'stale' ? m.last_attempt?.reason || '' : '',
        remaining_percent: null,
        remaining_exact: null,
        used_percent: null,
        resets_at: good?.resets_at ?? null,
        resets_display: formatET(good?.resets_at),
        observed_at: good?.observed_at ?? null,
        observed_display: formatET(good?.observed_at),
        last_attempt_at: m.last_attempt?.at ?? null,
        last_attempt_display: formatET(m.last_attempt?.at),
        pace: null,
        delta_24h: computeDelta24h(hist, nowMs),
        sparkline: computeSparkline(hist, nowMs),
      };
      if (good && status !== 'reset_passed') {
        entry.used_percent = good.used_percent;
        entry.remaining_percent = remainingPercent(good.used_percent);
        entry.remaining_exact = remainingExact(good.used_percent);
        if (status === 'current') {
          entry.pace = computePace(good.used_percent, good.resets_at, def.metrics[i].window_hours, Date.parse(good.observed_at));
        }
      }
      if (status === 'unavailable' && !entry.reason) entry.reason = 'No reading yet.';
      return entry;
    });
    const held = ps.resets && Array.isArray(ps.resets.list)
      ? ps.resets.list
        .filter((r) => r.count > 0 && !(r.expires_at && Date.parse(r.expires_at) <= nowMs))
        .map((r) => ({
          name: r.name,
          count: r.count,
          expires_at: r.expires_at,
          expires_display: formatET(r.expires_at),
          expiring_soon: Boolean(r.expires_at && Date.parse(r.expires_at) - nowMs <= 24 * 3600e3),
        }))
      : null;
    providers.push({
      resets: held,
      breakdown: ps.breakdown || null,
      overage: ps.overage || null,
      renews_on: nextRenewal(def.renews, nowMs),
      provider: pid,
      title: def.title,
      price: def.price || 0,
      tiers: def.tiers || [],
      method: ps.method || '',
      freshness: ps.freshness || null,
      freshness_note: ps.freshness_note || '',
      interval_sec: interval,
      metrics,
    });
  }
  return { generated_at: new Date(nowMs).toISOString(), generated_display: formatET(new Date(nowMs).toISOString()), providers };
}
