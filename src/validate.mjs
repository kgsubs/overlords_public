import { PROVIDERS } from './config.mjs';

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;
const fail = (m) => { throw new Error(m); };

function isoDate(v, what) {
  if (typeof v !== 'string' || !ISO.test(v) || !Number.isFinite(Date.parse(v))) fail(`bad date in ${what}`);
  return new Date(v).toISOString();
}
function text(v, what, { allowEmpty = false, max = 500 } = {}) {
  if (typeof v !== 'string' || v.length > max || (!allowEmpty && !v.trim())) fail(`bad text in ${what}`);
  return v;
}

// Parses and checks collector stdout. Error messages never repeat the data.
export function validateCollectorOutput(stdout, provider) {
  let o;
  try { o = JSON.parse(stdout); } catch { fail('output is not valid JSON'); }
  if (!o || typeof o !== 'object' || Array.isArray(o)) fail('output is not an object');
  if (o.provider !== provider) fail('provider mismatch');
  const known = new Map(PROVIDERS[provider].metrics.map((m) => [m.id, m.label]));
  const out = {
    provider,
    collected_at: isoDate(o.collected_at, 'collected_at'),
    method: text(o.method, 'method'),
    freshness: o.freshness,
    freshness_note: text(o.freshness_note ?? '', 'freshness_note', { allowEmpty: true }),
    metrics: [],
    unavailable: [],
  };
  if (out.freshness !== 'live' && out.freshness !== 'cli-activity') fail('bad freshness');
  if (!Array.isArray(o.metrics) || !Array.isArray(o.unavailable ?? [])) fail('metrics must be arrays');
  const seen = new Set();
  for (const m of o.metrics) {
    if (!m || typeof m !== 'object' || !known.has(m.id)) fail('unknown metric id');
    if (seen.has(m.id)) fail('duplicate metric id');
    seen.add(m.id);
    if (typeof m.used_percent !== 'number' || !Number.isFinite(m.used_percent) || m.used_percent < 0 || m.used_percent > 100) {
      fail('used_percent out of range');
    }
    const entry = {
      id: m.id,
      label: text(m.label ?? known.get(m.id), 'label', { max: 100 }),
      used_percent: m.used_percent,
      resets_at: m.resets_at === null || m.resets_at === undefined ? null : isoDate(m.resets_at, 'resets_at'),
      observed_at: isoDate(m.observed_at, 'observed_at'),
    };
    if (m.models !== undefined && m.models !== null) {
      entry.models = text(m.models, 'models', { allowEmpty: true, max: 200 });
    }
    out.metrics.push(entry);
  }
  for (const u of o.unavailable ?? []) {
    if (!u || typeof u !== 'object' || !known.has(u.id)) fail('unknown metric id');
    if (seen.has(u.id)) fail('duplicate metric id');
    seen.add(u.id);
    out.unavailable.push({
      id: u.id,
      label: text(u.label ?? known.get(u.id), 'label', { max: 100 }),
      reason: text(u.reason, 'reason', { max: 300 }),
    });
  }
  // Optional: resets held, by kind. Absent means the source did not say; [] means none held.
  if (o.resets !== undefined) {
    if (!Array.isArray(o.resets) || o.resets.length > 10) fail('resets must be a short array');
    out.resets = o.resets.map((r) => {
      if (!r || typeof r !== 'object') fail('bad reset entry');
      if (!Number.isInteger(r.count) || r.count < 0 || r.count > 1000) fail('reset count out of range');
      return {
        name: text(r.name, 'reset name', { max: 60 }),
        count: r.count,
        expires_at: r.expires_at === null || r.expires_at === undefined ? null : isoDate(r.expires_at, 'reset expires_at'),
      };
    });
  }
  // Optional: surface breakdown (e.g. Claude Code vs Chats).
  if (o.breakdown !== undefined) {
    if (!Array.isArray(o.breakdown) || o.breakdown.length > 10) fail('breakdown must be a short array');
    out.breakdown = o.breakdown.map((b) => {
      if (!b || typeof b !== 'object') fail('bad breakdown entry');
      if (typeof b.percent !== 'number' || !Number.isFinite(b.percent) || b.percent < 0 || b.percent > 100) {
        fail('breakdown percent out of range');
      }
      return { label: text(b.label, 'breakdown label', { max: 60 }), percent: b.percent };
    });
  }
  // Optional: extra usage / overage credits status.
  if (o.overage !== undefined) {
    if (!o.overage || typeof o.overage !== 'object' || Array.isArray(o.overage)) fail('bad overage');
    const ov = { enabled: Boolean(o.overage.enabled) };
    if (o.overage.unlimited !== undefined) ov.unlimited = Boolean(o.overage.unlimited);
    for (const k of ['used_dollars', 'limit_dollars', 'balance_dollars']) {
      if (o.overage[k] !== undefined && o.overage[k] !== null) {
        if (typeof o.overage[k] !== 'number' || !Number.isFinite(o.overage[k]) || o.overage[k] < 0) fail(`bad overage ${k}`);
        ov[k] = o.overage[k];
      } else if (o.overage[k] === null) {
        ov[k] = null;
      }
    }
    out.overage = ov;
  }
  return out;
}

// First line of stderr, cut to 200 chars, long base64/hex-like runs redacted.
export function sanitizeStderr(s) {
  const line = String(s ?? '').split(/\r?\n/).find((l) => l.trim()) ?? '';
  const redacted = line.replace(/[A-Za-z0-9+/_=-]{24,}/g, '[redacted]').replace(/[^\x20-\x7e]/g, '');
  return redacted.slice(0, 200).trim();
}
