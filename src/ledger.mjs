import fs from 'node:fs';
import path from 'node:path';
import { PROVIDERS } from './config.mjs';
import { writeFileAtomic } from './password.mjs';

const NY_DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function nyDayKey(tsMs) {
  return NY_DAY.format(new Date(tsMs));
}

function nyWeekMonday(tsMs) {
  const d = new Date(nyDayKey(tsMs) + 'T00:00:00.000Z');
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

const ROLLING_METRICS = new Set(
  Object.values(PROVIDERS).flatMap((p) => p.metrics.filter((m) => m.rolling).map((m) => m.id)),
);

function round2(n) {
  return Math.round(n * 100) / 100;
}

function calc5hBurst(recentHistory, obsMs) {
  if (!Array.isArray(recentHistory) || recentHistory.length < 2) return 0;
  const cutoff = obsMs - 5 * 3600e3;
  const pts = recentHistory.filter((p) => p[0] >= cutoff && p[0] <= obsMs);
  if (pts.length < 2) return 0;
  let inc = 0;
  for (let i = 1; i < pts.length; i++) {
    if (pts[i][1] > pts[i - 1][1]) inc += pts[i][1] - pts[i - 1][1];
  }
  return round2(inc);
}

/**
 * Durable 90-day daily & weekly cycle rollup stored in ledger.json.
 */
export class UsageLedger {
  constructor(stateDir) {
    this.file = stateDir ? path.join(stateDir, 'ledger.json') : null;
    this.data = { daily: {}, cycles: {} };
    if (this.file) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        if (raw && typeof raw === 'object') {
          this.data = { daily: raw.daily || {}, cycles: raw.cycles || {} };
        }
      } catch { /* fresh */ }
    }
  }

  save() {
    if (this.file) writeFileAtomic(this.file, JSON.stringify(this.data, null, 1));
  }

  record(metricId, usedPercent, resetsAt, observedAtIso, windowHours, recentHistory = []) {
    const obsMs = Date.parse(observedAtIso);
    if (!Number.isFinite(obsMs) || typeof usedPercent !== 'number' || !Number.isFinite(usedPercent)) return;
    const day = nyDayKey(obsMs);
    const byDay = (this.data.daily[metricId] ||= {});
    const prev = byDay[day];
    const burst = windowHours === 5 ? usedPercent : calc5hBurst(recentHistory, obsMs);
    const hit = usedPercent >= 100;

    if (!prev) {
      byDay[day] = {
        delta: 0,
        peak: round2(usedPercent),
        peak_5h: round2(burst),
        hit_limit: hit,
        samples: 1,
        last_used: round2(usedPercent),
        high_water: round2(usedPercent),
        last_ts: obsMs,
      };
    } else {
      const hw = prev.high_water ?? prev.last_used;
      if (usedPercent < hw - 5) {
        prev.high_water = round2(usedPercent);
      } else if (usedPercent > hw) {
        prev.delta = round2(prev.delta + (usedPercent - hw));
        prev.high_water = round2(usedPercent);
      }
      prev.peak = round2(Math.max(prev.peak, usedPercent));
      prev.peak_5h = round2(Math.max(prev.peak_5h, burst));
      prev.hit_limit = prev.hit_limit || hit;
      prev.samples += 1;
      prev.last_used = round2(usedPercent);
      prev.last_ts = obsMs;
    }

    // Prune daily entries older than 90 days.
    const cutoffDay = nyDayKey(obsMs - 90 * 86400e3);
    for (const k of Object.keys(byDay)) {
      if (k < cutoffDay) delete byDay[k];
    }

    if (windowHours === 168 && resetsAt) {
      const resetMs = Date.parse(resetsAt);
      if (Number.isFinite(resetMs)) {
        const rolling = ROLLING_METRICS.has(metricId);
        const cycleKey = rolling ? nyWeekMonday(obsMs) : new Date(resetMs).toISOString().slice(0, 13);
        const cycleResetIso = rolling
          ? new Date(Date.parse(cycleKey + 'T05:00:00.000Z') + 7 * 86400e3).toISOString()
          : new Date(resetMs).toISOString();
        const byCycle = (this.data.cycles[metricId] ||= {});
        const cur = byCycle[cycleKey];
        if (!cur) {
          byCycle[cycleKey] = {
            resets_at: cycleResetIso,
            started_at: new Date(obsMs).toISOString(),
            peak: round2(usedPercent),
            peak_5h: round2(burst),
            hit_limit: hit,
            days: [day],
            samples: 1,
          };
        } else {
          cur.peak = round2(Math.max(cur.peak, usedPercent));
          cur.peak_5h = round2(Math.max(cur.peak_5h, burst));
          cur.hit_limit = cur.hit_limit || hit;
          if (!cur.days.includes(day)) cur.days.push(day);
          cur.samples += 1;
        }
        const keys = Object.keys(byCycle).sort();
        while (keys.length > 12) {
          delete byCycle[keys.shift()];
        }
      }
    }
  }

  backfillFromHistory(history, metricsState) {
    if (!history || typeof history !== 'object') return false;
    if (Object.keys(this.data.daily).length > 0) return false;
    const defs = new Map();
    for (const p of Object.values(PROVIDERS)) {
      for (const m of p.metrics) defs.set(m.id, m.window_hours);
    }
    let added = 0;
    for (const [id, pts] of Object.entries(history)) {
      if (!Array.isArray(pts) || pts.length === 0) continue;
      const wh = defs.get(id) ?? 168;
      const resetsAt = metricsState?.[id]?.last_good?.resets_at ?? null;
      for (let i = 0; i < pts.length; i++) {
        const [ts, val] = pts[i];
        const resetMs = Date.parse(resetsAt);
        const inCurrentWeek = ts >= resetMs - 7 * 86400e3 && ts < resetMs;
        this.record(id, val, inCurrentWeek ? resetsAt : null, new Date(ts).toISOString(), wh, pts.slice(0, i + 1));
        added += 1;
      }
    }
    if (added > 0) this.save();
    return added > 0;
  }
}
