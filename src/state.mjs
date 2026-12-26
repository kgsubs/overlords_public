import fs from 'node:fs';
import path from 'node:path';
import { PROVIDERS } from './config.mjs';
import { UsageLedger } from './ledger.mjs';
import { writeFileAtomic } from './password.mjs';

export class UsageState {
  constructor(stateDir) {
    this.file = stateDir ? path.join(stateDir, 'state.json') : null;
    this.data = { providers: {}, metrics: {}, history: {} };
    if (this.file) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        if (raw && typeof raw === 'object') {
          this.data = { providers: raw.providers || {}, metrics: raw.metrics || {}, history: raw.history || {} };
        }
      } catch { /* fresh */ }
    }
    this.ledger = new UsageLedger(stateDir);
    // Older backfills assigned samples before the start of the week to the newest reset.
    // Rebuild only those invalid cycle aggregates. Daily history stays intact.
    for (const [id, cycles] of Object.entries(this.ledger.data.cycles)) {
      for (const [key, cycle] of Object.entries(cycles)) {
        const end = Date.parse(cycle.resets_at);
        const start = end - 7 * 86400e3;
        if (!(Date.parse(cycle.started_at) < start)) continue;
        const corrected = new UsageLedger(null);
        const history = (this.data.history[id] || []).filter(([ts]) => ts >= start && ts < end);
        for (const [ts, used] of history) {
          corrected.record(id, used, cycle.resets_at, new Date(ts).toISOString(), 168, history);
        }
        const replacement = corrected.data.cycles[id]?.[key];
        if (replacement) cycles[key] = replacement;
        else delete cycles[key];
      }
    }
    this.ledger.backfillFromHistory(this.data.history, this.data.metrics);
  }
  save() {
    if (this.file) writeFileAtomic(this.file, JSON.stringify(this.data, null, 1));
  }
  ensure(id) {
    return (this.data.metrics[id] ||= { last_good: null, last_attempt: null });
  }
  // `result` is validated collector output.
  applySuccess(provider, result, nowIso) {
    const prev = this.data.providers[provider] || {};
    // Held resets: kept from the last answer that reported them.
    const resets = result.resets !== undefined
      ? { list: result.resets, observed_at: result.collected_at }
      : prev.resets ?? null;
    const breakdown = result.breakdown !== undefined ? result.breakdown : prev.breakdown ?? null;
    const overage = result.overage !== undefined ? result.overage : prev.overage ?? null;
    this.data.providers[provider] = {
      resets,
      breakdown,
      overage,
      method: result.method,
      freshness: result.freshness,
      freshness_note: result.freshness_note,
      last_success_at: nowIso,
    };
    const nowMs = Date.parse(nowIso);
    const cutoff = (Number.isFinite(nowMs) ? nowMs : Date.now()) - 7 * 86400e3;
    const seen = new Set();
    const defs = new Map(PROVIDERS[provider].metrics.map((d) => [d.id, d.window_hours]));
    for (const m of result.metrics) {
      seen.add(m.id);
      const e = this.ensure(m.id);
      e.last_good = {
        label: m.label, used_percent: m.used_percent, resets_at: m.resets_at,
        observed_at: m.observed_at, collected_at: result.collected_at,
        ...(m.models ? { models: m.models } : {}),
      };
      e.last_attempt = { at: nowIso, ok: true, reason: '' };
      const ts = Date.parse(m.observed_at);
      if (Number.isFinite(ts)) {
        const arr = (this.data.history[m.id] ||= []);
        const last = arr[arr.length - 1];
        if (!last || ts - last[0] >= 600_000 || Math.abs(m.used_percent - last[1]) >= 0.1) {
          arr.push([ts, m.used_percent]);
        }
        while (arr.length && arr[0][0] < cutoff) arr.shift();
      }
      this.ledger.record(m.id, m.used_percent, m.resets_at, m.observed_at, defs.get(m.id) ?? 168, this.data.history[m.id]);
    }
    for (const u of result.unavailable) {
      seen.add(u.id);
      this.ensure(u.id).last_attempt = { at: nowIso, ok: false, reason: u.reason };
    }
    for (const def of PROVIDERS[provider].metrics) {
      if (!seen.has(def.id)) {
        this.ensure(def.id).last_attempt = { at: nowIso, ok: false, reason: 'The source did not report this allowance.' };
      }
    }
    this.save();
    this.ledger.save();
  }
  applyFailure(provider, reason, nowIso) {
    for (const def of PROVIDERS[provider].metrics) {
      this.ensure(def.id).last_attempt = { at: nowIso, ok: false, reason };
    }
    this.save();
    this.ledger.save();
  }
}
