import { PROVIDERS } from './config.mjs';

// Formatted in the computer's own time zone, e.g. "Fri Nov 6, 7:00 PM UTC".
export function formatLocal(iso) {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  const fmt = new Intl.DateTimeFormat('en-US', {
    weekday: 'short', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  });
  const p = Object.fromEntries(fmt.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return `${p.weekday} ${p.month} ${p.day}, ${p.hour}:${p.minute} ${p.dayPeriod} ${p.timeZoneName}`;
}

export function remainingPercent(used) {
  return Math.round(Math.min(100, Math.max(0, 100 - used)));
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

export function buildUsage(state, intervals, nowMs, enabled = PROVIDERS.map((p) => p.id)) {
  const providers = [];
  for (const def of PROVIDERS) {
    const pid = def.id;
    if (!enabled.includes(pid)) continue;
    const ps = state.providers[pid] || {};
    const interval = intervals[pid];
    const ids = Array.isArray(ps.metric_ids) ? ps.metric_ids : [];
    const metrics = ids.map((id) => {
      const m = state.metrics[id] || {};
      const status = metricStatus(m, interval, nowMs);
      const good = m.last_good;
      const entry = {
        id,
        label: good?.label || m.label || id,
        status,
        reason: status === 'unavailable' || status === 'stale' ? m.last_attempt?.reason || '' : '',
        remaining_percent: null,
        used_percent: null,
        resets_at: good?.resets_at ?? null,
        resets_display: formatLocal(good?.resets_at),
        observed_at: good?.observed_at ?? null,
        observed_display: formatLocal(good?.observed_at),
        last_attempt_at: m.last_attempt?.at ?? null,
        last_attempt_display: formatLocal(m.last_attempt?.at),
      };
      if (good && status !== 'reset_passed') {
        entry.used_percent = good.used_percent;
        entry.remaining_percent = remainingPercent(good.used_percent);
      }
      if (status === 'unavailable' && !entry.reason) entry.reason = 'No reading yet.';
      return entry;
    });
    const held = ps.resets && Array.isArray(ps.resets.list)
      ? ps.resets.list
        .filter((r) => r.count > 0 && !(r.expires_at && Date.parse(r.expires_at) <= nowMs))
        .map((r) => ({ name: r.name, count: r.count, expires_at: r.expires_at, expires_display: formatLocal(r.expires_at) }))
      : null;
    providers.push({
      provider: pid,
      resets: held,
      title: def.title,
      method: ps.method || '',
      freshness: ps.freshness || null,
      freshness_note: ps.freshness_note || '',
      interval_sec: interval,
      // Shown when there are no metrics: why the provider has nothing to show.
      message: metrics.length ? '' : ps.last_error?.reason || ps.note || 'No reading yet.',
      metrics,
    });
  }
  const iso = new Date(nowMs).toISOString();
  return { generated_at: iso, generated_display: formatLocal(iso), providers };
}
