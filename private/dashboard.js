'use strict';
const panels = document.getElementById('panels');
const updated = document.getElementById('updated');
const checks = document.getElementById('checks');
const readLine = document.getElementById('read');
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

// One row per allowance. Every row has the same parts, in the same places:
//   Label                                   [Stale]
//   (ring)  53%                        4d 15h
//           left              until Fri 11:37 PM
//   note: why it is stale, unavailable or waiting (only when there is one)
// The ring fills with the share used and takes the tone of what is left.
// The two stats share one treatment: a value over a muted caption.
// Phones rearrange the same parts into two lines (see dashboard.css):
//   (ring)  Label                     53%
//           4d 15h until Fri 11:37 PM left
function buildMetric() {
  const r = {};
  r.root = mk('div', 'metric');
  r.head = mk('div', 'head');
  r.label = mk('p', 'label');
  r.badge = mk('span', 'badge', 'Stale');
  add(r.head, r.label, r.badge);
  r.ring = mk('div', 'ring');
  r.value = mk('p', 'value');
  r.caption = mk('p', 'caption amount');
  r.cd = mk('p', 'value minor');
  r.until = mk('p', 'caption until');
  r.right = add(mk('div', 'stat end'), r.cd, r.until);
  r.body = add(mk('div', 'body'), r.ring, add(mk('div', 'stat'), r.value, r.caption), r.right);
  r.note = mk('p', 'note');
  add(r.root, r.head, r.body, r.note);
  return r;
}

// Colour by how much is left: green 60% or more, blue 35 to 59%, orange 15 to 34%, red under 15%.
function toneFor(left) {
  if (left >= 60) return 'tone-good';
  if (left >= 35) return 'tone-fair';
  if (left >= 15) return 'tone-low';
  return 'tone-critical';
}

const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : null;

// Sets the ring to the share used. On first show it counts up from empty.
function setRing(r, used) {
  if (!r.ring.style || typeof r.ring.style.setProperty !== 'function') return;
  const target = String(Math.min(100, Math.max(0, used)));
  if (r.ringNow === target) return;
  const first = r.ringNow === undefined || r.ringNow === null;
  r.ringNow = target;
  if (first && raf && !reduced()) {
    r.ring.style.setProperty('--p', '0');
    raf(() => raf(() => r.ring.style.setProperty('--p', target)));
  } else {
    r.ring.style.setProperty('--p', target);
  }
}

// Short time, in the browser's own time zone, for the caption under the countdown:
// "1:13 PM" today, "Fri 11:37 PM" within 6 days, "Mon Dec 21, 9:00 AM" further out.
const NY = undefined; // the browser's own time zone
const dayKey = new Intl.DateTimeFormat('en-CA', { timeZone: NY, year: 'numeric', month: '2-digit', day: '2-digit' });
const fmtTime = new Intl.DateTimeFormat('en-US', { timeZone: NY, hour: 'numeric', minute: '2-digit' });
const fmtDayTime = new Intl.DateTimeFormat('en-US', { timeZone: NY, weekday: 'short', hour: 'numeric', minute: '2-digit' });
const fmtDateTime = new Intl.DateTimeFormat('en-US', { timeZone: NY, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
function shortWhen(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const d = new Date(t);
  if (dayKey.format(d) === dayKey.format(new Date())) return fmtTime.format(d);
  if (t - Date.now() < 6 * 86400e3) return fmtDayTime.format(d).replace(/^(\w+),/, '$1');
  return fmtDateTime.format(d);
}

function updateMetric(r, m) {
  setText(r.label, shortLabel(m.label));
  const gone = m.status === 'unavailable';
  const reset = !gone && passed(m);
  const ok = !gone && !reset;
  const stale = ok && m.status === 'stale';
  const cls = ok ? `metric ${toneFor(m.remaining_percent)}${stale ? ' stale' : ''}` : 'metric idle';
  if (r.root.className !== cls) r.root.className = cls;
  show(r.badge, stale);
  if (ok) {
    setRing(r, 100 - m.remaining_percent);
    setText(r.value, `${m.remaining_percent}%`);
    setText(r.caption, 'left');
    show(r.right, Boolean(m.resets_at));
    setText(r.cd, m.resets_at ? resetsIn(Date.parse(m.resets_at) - Date.now()) : '');
    setText(r.until, m.resets_at ? `until ${shortWhen(m.resets_at)}` : '');
    if (r.until.title !== undefined) r.until.title = m.resets_display ? `Resets ${m.resets_display}` : '';
    setText(r.note, stale ? m.reason || '' : '');
    show(r.note, stale && Boolean(m.reason));
    return;
  }
  setRing(r, 0);
  r.ringNow = null;
  show(r.right, false);
  setText(r.cd, '');
  setText(r.until, '');
  if (gone) {
    setText(r.value, '—');
    setText(r.caption, 'unavailable');
    setText(r.note, m.reason || '');
    show(r.note, Boolean(m.reason));
  } else {
    setText(r.value, 'Reset');
    setText(r.caption, 'waiting for a new reading');
    setText(r.note, `Reset ${m.resets_display}.`);
    show(r.note, Boolean(m.resets_display));
  }
}

function buildPanel(p) {
  const r = {};
  r.root = mk('section', `panel accent-${p.provider}`);
  add(r.root, mk('h2', '', p.title));
  r.metrics = add(mk('div', 'metrics'));
  // Shown instead of rows when a provider has nothing to show, with the reason.
  r.message = mk('p', 'note empty');
  r.held = mk('ul', 'held');
  r.heldKey = null;
  add(r.root, r.message, r.metrics, r.held);
  return r;
}

// Use-by date for a held reset: "Dec 26" or "Mar 9" within the next 300 days, "Mar 9, 2028" further out.
// The full time is in the tooltip.
const fmtDay = new Intl.DateTimeFormat('en-US', { timeZone: NY, month: 'short', day: 'numeric' });
const fmtDayYear = new Intl.DateTimeFormat('en-US', { timeZone: NY, month: 'short', day: 'numeric', year: 'numeric' });
function useBy(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  return (t - Date.now() < 300 * 86400e3 ? fmtDay : fmtDayYear).format(new Date(t));
}

// Resets the plan has granted and not yet used, one line per kind, under the rows
// (on phones, beside the card title):
//   3 Fable resets                    use by Mar 9
// Hidden when the source reports none, or has not said.
function updateHeld(pr, p) {
  const list = (p.resets || []).filter((x) => x.count > 0 && !(x.expires_at && Date.parse(x.expires_at) <= Date.now()));
  const key = JSON.stringify(list.map((x) => [x.name, x.count, x.expires_at, useBy(x.expires_at)]));
  if (key === pr.heldKey) return;
  pr.heldKey = key;
  pr.held.replaceChildren();
  for (const x of list) {
    const what = mk('p', 'held-what');
    add(what, mk('strong', '', String(x.count)), document.createTextNode(` ${x.name}${x.count === 1 ? '' : 's'}`));
    // Phones hide "use" to fit the line beside the card title: "3 Fable resets  by Mar 9".
    const when = mk('p', 'caption');
    if (x.expires_at) add(when, mk('span', 'use', 'use '), document.createTextNode(`by ${useBy(x.expires_at)}`));
    if (x.expires_display) when.title = `Expires ${x.expires_display}`;
    add(pr.held, add(mk('li', ''), what, when));
  }
  show(pr.held, list.length > 0);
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
      p.metrics.forEach((m) => {
        const r = buildMetric();
        refs.set(m.id, r);
        add(pr.metrics, r.root);
      });
      add(panels, pr.root);
    });
  }
  for (const p of data.providers) for (const m of p.metrics) updateMetric(refs.get(m.id), m);
  data.providers.forEach((p, pi) => {
    const pr = panelRefs.get(pi);
    updateHeld(pr, p);
    setText(pr.message, p.metrics.length ? '' : p.message || '');
    show(pr.message, p.metrics.length === 0);
  });
  setText(updated, `Page updated ${data.generated_display}`);
  const secs = data.providers.map((p) => p.interval_sec).filter((n) => n > 0);
  if (secs.length) {
    const lo = Math.min(...secs), hi = Math.max(...secs);
    setText(checks, lo === hi ? `Checks every ${every(lo)}` : `Checks every ${every(lo)} to ${every(hi)}`);
  }
  // Last reading once for the page, in the footer: the newest reading on any card.
  // A row whose own reading is older shows its Stale badge and reason.
  let newest = null;
  for (const p of data.providers) {
    for (const m of p.metrics) {
      if (m.observed_at && (!newest || Date.parse(m.observed_at) > Date.parse(newest.observed_at))) newest = m;
    }
  }
  if (readLine) setText(readLine, newest ? `Last reading ${newest.observed_display}` : '');
  const notes = data.providers.filter((p) => p.freshness_note).map((p) => `${p.title}: ${p.freshness_note}`);
  show(details, notes.length > 0);
  setText(detailsText, notes.join(' '));
}

// Light/dark buttons in the footer. The saved choice is applied before the page draws by /assets/theme.js.
const modeBtns = { light: document.getElementById('theme-light'), dark: document.getElementById('theme-dark') };
const darkQuery = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
function currentMode() {
  const set = document.documentElement && document.documentElement.getAttribute('data-theme');
  if (set === 'light' || set === 'dark') return set;
  return darkQuery && darkQuery.matches ? 'dark' : 'light';
}
function markMode() {
  const m = currentMode();
  for (const [k, b] of Object.entries(modeBtns)) if (b) b.setAttribute('aria-pressed', String(k === m));
}
for (const [k, b] of Object.entries(modeBtns)) {
  if (!b) continue;
  b.addEventListener('click', () => {
    document.documentElement.setAttribute('data-theme', k);
    try { localStorage.setItem('overlords-theme', k); } catch (e) { /* not saved; still applies now */ }
    markMode();
  });
}
if (darkQuery && darkQuery.addEventListener) darkQuery.addEventListener('change', markMode);
if (modeBtns.light || modeBtns.dark) markMode();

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
