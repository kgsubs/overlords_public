'use strict';
const panels = document.getElementById('panels');
const updated = document.getElementById('updated');
const checks = document.getElementById('checks');
const details = document.getElementById('details');
const detailsText = document.getElementById('details-text');

// "Current week (all models)" shows as "All models", "Current week (Fable)" as "Fable".
function shortLabel(label) {
  const m = /^Current week \((.+)\)$/.exec(label || '');
  if (!m) return label || '';
  return m[1] === 'all models' ? 'All models' : m[1];
}

function mk(tag, cls, text) {
  const e = document.createElement(tag);
  e.base = cls || '';
  e.className = e.base;
  if (text !== undefined && text !== null) e.textContent = text;
  return e;
}

function add(parent, ...kids) { for (const k of kids) parent.appendChild(k); return parent; }

// Writes only when the value changed, so an unchanged reading touches nothing.
function setText(node, v) { if (node.textContent !== v) node.textContent = v; }
function show(node, on) {
  const c = node.base + (on ? '' : ' hidden');
  if (node.className !== c) node.className = c;
}

function resetsIn(ms) {
  const mins = Math.max(0, Math.floor(ms / 60000));
  const d = Math.floor(mins / 1440), h = Math.floor((mins % 1440) / 60), mi = mins % 60;
  if (d > 0) return `${d}d ${h}h`;
  return `${h}h ${mi}m`;
}

function every(sec) { return sec % 60 === 0 ? `${sec / 60} min` : `${sec} sec`; }

// Also checked here, so a page that cannot refresh never shows a pre-reset figure as current.
function passed(m) {
  return m.status === 'reset_passed' || Boolean(m.resets_at && Date.parse(m.resets_at) <= Date.now());
}

const reducedQuery = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
const reduced = () => Boolean(reducedQuery && reducedQuery.matches);

const refs = new Map();
const panelRefs = new Map();
let panelOrder = '';

function buildMetric(secondary) {
  const r = {};
  r.root = mk('div', secondary ? 'metric secondary' : 'metric');
  r.label = mk('p', 'label');
  r.live = mk('div', 'live');
  r.pct = mk('p', 'big');
  r.cd = mk('p', 'big');
  r.cdCol = mk('div', 'col');
  r.fill = mk('div', 'fill');
  const pair = add(mk('div', 'pair'),
    add(mk('div', 'col'), r.pct, mk('p', 'unit', 'remaining')),
    add(r.cdCol, r.cd, mk('p', 'unit', 'until reset')));
  add(r.live, pair, add(mk('div', 'meter'), r.fill));
  r.fill.addEventListener('transitionend', (e) => {
    if (e.target === r.fill && e.propertyName === 'width' && !reduced()) r.fill.className = 'fill glint';
  });
  r.fill.addEventListener('animationend', () => { r.fill.className = 'fill'; });
  r.word = mk('p', 'big word');
  r.msg = mk('p', 'line');
  r.sub = mk('p', 'line small');
  r.meta = mk('div', 'meta');
  r.resets = mk('p', 'line');
  r.read = mk('p', 'line');
  add(r.meta, r.resets, r.read);
  r.badge = mk('span', 'badge', 'Stale');
  r.err = mk('p', 'small err');
  add(r.root, r.label, r.live, r.word, r.msg, r.sub, r.meta, r.badge, r.err);
  r.pctNow = null;
  return r;
}

function setFill(r, target) {
  const w = `${target}%`;
  if (r.pctNow === null || r.pctNow === target) {
    if (r.pctNow === null) { r.fill.className = 'fill'; r.fill.style.width = w; }
  } else if (reduced()) {
    r.fill.className = 'fill';
    r.fill.style.width = w;
  } else {
    r.fill.className = 'fill glide';
    void r.fill.offsetWidth; // commit the transition before the width changes
    r.fill.style.width = w;
  }
  r.pctNow = target;
}

function updateMetric(r, m, shared) {
  setText(r.label, shortLabel(m.label));
  const gone = m.status === 'unavailable';
  const reset = !gone && passed(m);
  const ok = !gone && !reset;
  show(r.live, ok);
  show(r.word, !ok);
  show(r.msg, reset);
  show(r.sub, !ok);
  show(r.meta, ok && !shared);
  show(r.badge, ok && m.status === 'stale');
  show(r.err, ok && m.status === 'stale' && Boolean(m.reason));
  if (!ok) {
    r.pctNow = null;
    setText(r.pct, '');
    setText(r.cd, '');
    if (gone) {
      setText(r.word, 'Unavailable');
      setText(r.sub, m.reason || '');
      show(r.sub, Boolean(m.reason));
    } else {
      setText(r.word, 'Reset');
      setText(r.msg, `Reset at ${m.resets_display}. Waiting for a new reading.`);
      setText(r.sub, `Last reading ${m.observed_display}`);
    }
    return;
  }
  setText(r.pct, `${m.remaining_percent}%`);
  show(r.cdCol, Boolean(m.resets_at));
  setText(r.cd, m.resets_at ? resetsIn(Date.parse(m.resets_at) - Date.now()) : '');
  setFill(r, m.remaining_percent);
  show(r.resets, Boolean(m.resets_display));
  setText(r.resets, m.resets_display ? `Resets ${m.resets_display}` : '');
  setText(r.read, `Last reading ${m.observed_display}`);
  setText(r.err, m.reason || '');
}

function buildPanel(p) {
  const r = {};
  r.root = mk('section', `panel accent-${p.provider}`);
  add(r.root, mk('h2', '', p.title));
  r.metrics = add(mk('div', 'metrics'));
  r.shared = mk('div', 'meta shared');
  r.resets = mk('p', 'line');
  r.read = mk('p', 'line');
  add(r.shared, r.resets, r.read);
  r.message = mk('p', 'small');
  add(r.root, r.message, r.metrics, r.shared);
  return r;
}

function render(data) {
  const key = data.providers.map((p) => `${p.provider}:${p.metrics.map((m) => m.id).join(',')}`).join('|');
  if (key !== panelOrder) {
    panelOrder = key;
    refs.clear();
    panelRefs.clear();
    panels.replaceChildren();
    data.providers.forEach((p, pi) => {
      const pr = buildPanel(p);
      panelRefs.set(pi, pr);
      p.metrics.forEach((m, i) => {
        const r = buildMetric(i > 0);
        refs.set(m.id, r);
        add(pr.metrics, r.root);
      });
      add(panels, pr.root);
    });
  }
  data.providers.forEach((p, pi) => {
    const pr = panelRefs.get(pi);
    setText(pr.message, p.metrics.length ? '' : p.message || '');
    show(pr.message, p.metrics.length === 0);
    const shown = p.metrics.filter((m) => m.status !== 'unavailable' && !passed(m));
    const shared = shown.length > 1 && shown.length === p.metrics.length &&
      shown.every((m) => m.resets_display === shown[0].resets_display && m.observed_display === shown[0].observed_display);
    for (const m of p.metrics) updateMetric(refs.get(m.id), m, shared);
    show(pr.shared, shared);
    if (shared) {
      show(pr.resets, Boolean(shown[0].resets_display));
      setText(pr.resets, shown[0].resets_display ? `Resets ${shown[0].resets_display}` : '');
      setText(pr.read, `Last reading ${shown[0].observed_display}`);
    }
  });
  setText(updated, `Page updated ${data.generated_display}`);
  const secs = data.providers.map((p) => p.interval_sec).filter((n) => n > 0);
  if (secs.length) {
    const lo = Math.min(...secs), hi = Math.max(...secs);
    setText(checks, lo === hi ? `Checks every ${every(lo)}` : `Checks every ${every(lo)} to ${every(hi)}`);
  }
  const notes = data.providers.filter((p) => p.freshness_note).map((p) => `${p.title}: ${p.freshness_note}`);
  show(details, notes.length > 0);
  setText(detailsText, notes.join(' '));
}

let last = null;
async function load() {
  try {
    const r = await fetch('/api/usage', { cache: 'no-store', credentials: 'same-origin' });
    if (r.status === 401) { location.reload(); return; }
    if (r.ok) { last = await r.json(); render(last); return; }
  } catch (e) { /* try again next tick */ }
  if (last) render(last);
}
load();
setInterval(load, 60000);
