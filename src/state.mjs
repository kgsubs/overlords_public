import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './password.mjs';

export class UsageState {
  constructor(stateDir) {
    this.file = stateDir ? path.join(stateDir, 'state.json') : null;
    this.data = { providers: {}, metrics: {} };
    if (this.file) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        if (raw && typeof raw === 'object') {
          this.data = { providers: raw.providers || {}, metrics: raw.metrics || {} };
        }
      } catch { /* fresh */ }
    }
  }
  save() {
    if (this.file) writeFileAtomic(this.file, JSON.stringify(this.data, null, 1));
  }
  ensure(id) {
    return (this.data.metrics[id] ||= { label: '', last_good: null, last_attempt: null });
  }
  ids(provider) {
    const ids = this.data.providers[provider]?.metric_ids;
    return Array.isArray(ids) ? ids : [];
  }
  // `result` is validated collector output. The ids it reports become the provider's metric list.
  applySuccess(provider, result, nowIso) {
    const ids = [];
    for (const m of result.metrics) {
      ids.push(m.id);
      const e = this.ensure(m.id);
      e.label = m.label;
      e.last_good = {
        label: m.label, used_percent: m.used_percent, resets_at: m.resets_at,
        observed_at: m.observed_at, collected_at: result.collected_at,
      };
      e.last_attempt = { at: nowIso, ok: true, reason: '' };
    }
    for (const u of result.unavailable) {
      ids.push(u.id);
      const e = this.ensure(u.id);
      e.label = u.label;
      e.last_attempt = { at: nowIso, ok: false, reason: u.reason };
    }
    for (const id of Object.keys(this.data.metrics)) {
      if (id.startsWith(`${provider}.`) && !ids.includes(id)) delete this.data.metrics[id];
    }
    // Held resets: kept from the last answer that reported them.
    const prevResets = this.data.providers[provider]?.resets ?? null;
    const resets = result.resets !== undefined ? { list: result.resets, observed_at: result.collected_at } : prevResets;
    this.data.providers[provider] = {
      resets,
      method: result.method,
      freshness: result.freshness,
      freshness_note: result.freshness_note,
      last_success_at: nowIso,
      metric_ids: ids,
      note: ids.length === 0 ? 'The account reported no limits.' : '',
      last_error: null,
    };
    this.save();
  }
  applyFailure(provider, reason, nowIso) {
    const ps = (this.data.providers[provider] ||= {});
    ps.last_error = { at: nowIso, reason };
    for (const id of this.ids(provider)) {
      this.ensure(id).last_attempt = { at: nowIso, ok: false, reason };
    }
    this.save();
  }
}
