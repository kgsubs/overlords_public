import { PROVIDERS } from './config.mjs';
import { nyDayKey } from './ledger.mjs';

const fmtDay = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  month: 'short',
  day: 'numeric',
});

function shortDayLabel(dayStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dayStr || '');
  if (!m) return dayStr;
  return fmtDay.format(new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))));
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

/**
 * Evaluates daily (14d), weekly (8w), and downgrade readiness per provider.
 */
export function buildPlanFit(ledgerData, _stateData, nowMs) {
  const dailyMap = ledgerData?.daily || {};
  const cyclesMap = ledgerData?.cycles || {};
  const providers = [];
  let totalMonthly = 0;
  let potentialSavings = 0;
  let readyCount = 0;

  // Build last 14 NY calendar days (oldest -> newest).
  const days14 = [];
  for (let i = 13; i >= 0; i--) {
    days14.push(new Date(Date.parse(nyDayKey(nowMs)) - i * 86400e3).toISOString().slice(0, 10));
  }

  for (const [pid, def] of Object.entries(PROVIDERS)) {
    const primary = def.primary_metrics || [];
    const burst = def.burst_metrics || [];
    const tiers = [...(def.tiers || [])].sort((a, b) => a.max_pct - b.max_pct);

    const daily_14d = days14.filter((day) => [...primary, ...burst].some((id) => dailyMap[id]?.[day])).map((day) => {
      let used = null;
      let peak5h = null;
      let hit = false;
      for (const mid of primary) {
        const d = dailyMap[mid]?.[day];
        if (d) {
          used = Math.max(used, d.delta || 0);
          hit = hit || Boolean(d.hit_limit);
        }
      }
      for (const bid of burst) {
        const d = dailyMap[bid]?.[day];
        if (d) {
          peak5h = Math.max(peak5h, d.peak_5h || 0);
          hit = hit || Boolean(d.hit_limit);
        }
      }
      return {
        day,
        label: shortDayLabel(day),
        used: used === null ? null : round1(used),
        peak_5h: peak5h === null ? null : peak5h,
        hit_limit: hit,
      };
    });

    // Use the Monday of the reset week across all model allowances.
    const merged = new Map();
    for (const mid of primary) {
      const cycs = cyclesMap[mid] || {};
      for (const c of Object.values(cycs)) {
        const reset = Date.parse(c.resets_at);
        if (!Number.isFinite(reset)) continue;
        const monday = new Date(nyDayKey(reset));
        monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
        const ckey = monday.toISOString().slice(0, 10);
        const cur = merged.get(ckey) || {
          key: ckey,
          daysByMetric: {},
          peaks: {},
          resets_at: c.resets_at,
          peak: 0,
          peak_5h: 0,
          hit_limit: false,
        };
        const daySet = (cur.daysByMetric[mid] ||= new Set());
        for (const d of c.days || []) daySet.add(d);
        cur.peaks[mid] = Math.max(cur.peaks[mid] || 0, c.peak || 0);
        cur.peak = Math.max(cur.peak, c.peak || 0);
        cur.peak_5h = Math.max(cur.peak_5h, c.peak_5h || 0);
        cur.hit_limit = cur.hit_limit || Boolean(c.hit_limit);
        if (Date.parse(c.resets_at) > Date.parse(cur.resets_at)) cur.resets_at = c.resets_at;
        merged.set(ckey, cur);
      }
    }

    const weekly_8w = [...merged.values()]
      .sort((a, b) => a.key.localeCompare(b.key))
      .slice(-8)
      .map((c) => {
        const resetMs = Date.parse(c.resets_at);
        const complete = Number.isFinite(resetMs) && resetMs <= nowMs;
        return {
          key: c.key,
          label: shortDayLabel(c.key),
          resets_at: c.resets_at,
          metric_peaks: c.peaks,
          peak: c.peak,
          peak_5h: round1(c.peak_5h),
          complete,
          full_week: complete && primary.every(id => (c.daysByMetric[id]?.size || 0) >= 7),
          hit_limit: c.hit_limit,
        };
      });

    const completed = weekly_8w.filter((w) => w.full_week);
    const recent4 = completed.slice(-4);
    const maxWeekPeak = Math.max(0, ...weekly_8w.map((w) => w.peak));
    const evaluated = [...recent4, ...weekly_8w.filter(w => !w.full_week)];
    const maxCompletedPeak = Math.max(0, ...recent4.map((w) => w.peak), ...weekly_8w.filter((w) => !w.full_week).map((w) => w.peak));
    const max5hBurst = Math.max(0, ...daily_14d.map((d) => d.peak_5h));

    let verdict;
    const missingBurst = burst.some(id => !days14.some(day => dailyMap[id]?.[day]));
    if (completed.length < 2 || missingBurst) {
      verdict = {
        status: 'collecting',
        label: 'Collecting',
        detail: `Weekly peak ${weekly_8w.length ? round1(maxWeekPeak) + "%" : "pending"} · ${Math.min(2, completed.length)} of 2 full weeks recorded${missingBurst ? " · Waiting for 5-hour readings" : ""}`,
        savings: 0,
        recommended: null,
      };
    } else {
      readyCount += 1;
      const fit = tiers.find((t) => {
        const cap = t.max_pct * 0.8;
        const weeklyOk = evaluated.every(w => primary.every(id => {
          const limit = t.excluded_metrics?.includes(id) ? 0 : cap;
          return (w.metric_peaks[id] || 0) <= limit;
        }));
        const burstOk = (def.burst_metrics || []).length === 0 || max5hBurst <= cap;
        return weeklyOk && burstOk;
      });
      if (fit && burst.some(id => days14.some(day => !dailyMap[id]?.[day]))) {
        readyCount -= 1;
        verdict = { status: 'collecting', label: 'Collecting', detail: 'Missing daily burst readings', savings: 0, recommended: null };
      } else if (fit) {
        const savings = Math.max(0, Math.round(def.price - fit.price));
        potentialSavings += savings;
        verdict = {
          status: 'downgrade',
          label: burst.length ? `${fit.name} plan would cover your recorded usage` : `${fit.name} plan would likely cover weekly usage${fit.estimated ? " · weekly limit estimated" : ""}`,
          detail: `Weekly peak ${round1(maxCompletedPeak)}%${burst.length ? " · 5-hour peak " + round1(max5hBurst) + "%" : ""} · save $${savings}/mo`,
          savings,
          recommended: fit.name,
        };
      } else {
        verdict = {
          status: 'keep',
          label: tiers.some(t => t.estimated) ? "Weekly usage would exceed the estimated Plus plan safety budget" : `Keep ${def.title}`,
          detail: `Weekly peak ${round1(maxCompletedPeak)}%${burst.length ? " · 5-hour peak " + round1(max5hBurst) + "%" : ""}`,
          savings: 0,
          recommended: def.title,
        };
      }
    }

    totalMonthly += def.price || 0;
    providers.push({
      provider: pid,
      title: def.title,
      price: def.price || 0,
      tiers,
      verdict,
      max_week_peak: round1(maxWeekPeak),
      max_5h_burst: round1(max5hBurst),
      daily_14d,
      weekly_8w,
    });
  }

  return {
    generated_at: new Date(nowMs).toISOString(),
    summary: {
      total_monthly: totalMonthly,
      potential_savings: potentialSavings,
      ready_count: readyCount,
      total_count: providers.length,
    },
    providers,
  };
}
