'use strict';
const panels = document.getElementById('panels');
const updated = document.getElementById('updated');
const spend = document.getElementById('spend');
const checks = document.getElementById('checks');
const details = document.getElementById('details');
const detailsText = document.getElementById('details-text');

const LABELS = { 'claude.week_all': 'All models, weekly', 'claude.week_fable': 'Fable, weekly' };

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

const refs = new Map();
const panelRefs = new Map();
let panelOrder = '';

function buildMetric() {
  const r = {};
  r.root = mk('article', 'metric');
  r.head = mk('div', 'head');
  r.label = mk('h3', 'label');
  r.badge = mk('span', 'badge', 'Stale');
  add(r.head, r.label, r.badge);
  r.value = mk('p', 'value');
  r.caption = mk('p', 'caption amount');
  r.cd = mk('p', 'value minor');
  r.until = mk('p', 'caption until');
  r.right = add(mk('div', 'stat end'), r.cd, r.until);
  r.body = add(mk('div', 'body'), add(mk('div', 'stat'), r.value, r.caption), r.right);
  r.meta = mk('p', 'meta');
  r.bullet = mk('div', 'bullet');
  r.bulletZones = mk('div', 'bullet-zones');
  r.bulletProj = mk('div', 'bullet-proj hidden');
  r.bulletFill = mk('div', 'bullet-fill');
  r.legend = mk('ul', 'legend');
  r.nowLabel = mk('span', 'lane-label');
  r.peakLabel = mk('span', 'lane-label');
  r.peakFill = mk('div', 'bullet-fill');
  r.peakZones = mk('div', 'bullet-zones');
  r.peakLane = add(mk('div', 'peak-lane'), r.peakLabel, add(mk('div', 'bullet-track'), r.peakFill, r.peakZones));
  add(r.bullet, r.nowLabel, add(mk('div', 'bullet-track'), r.bulletZones, r.bulletProj, r.bulletFill), r.peakLane);
  r.note = mk('p', 'note');
  add(r.root, r.head, r.body, add(mk('div', 'chart'), r.meta, r.bullet, r.legend), r.note);
  return r;
}

// Colour by how much is left: green 60% or more, blue 35 to 59%, orange 15 to 34%, red under 15%.
function toneFor(left) {
  if (left >= 60) return 'tone-good';
  if (left >= 35) return 'tone-fair';
  if (left >= 15) return 'tone-low';
  return 'tone-critical';
}

const NY = 'America/New_York';
const dayKey = new Intl.DateTimeFormat('en-CA', { timeZone: NY, year: 'numeric', month: '2-digit', day: '2-digit' });
const fmtDateTime = new Intl.DateTimeFormat('en-US', { timeZone: NY, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function fmtPct(exact, fallback) {
  const n = typeof exact === 'number' && Number.isFinite(exact) ? exact : fallback;
  if (typeof n !== 'number' || !Number.isFinite(n)) return '—';
  const r = Math.round(n * 10) / 10;
  return `${Number.isInteger(r) ? r : r.toFixed(1)}%`;
}

function updateBullet(r, m, tiers) {
  if (!r.bullet) return;
  if (m.status === 'unavailable' || passed(m)) {
    show(r.bullet, false);
    return;
  }
  show(r.bullet, true);
  const used = Math.min(100, Math.max(0, typeof m.used_percent === 'number' ? m.used_percent : 0));
  if (r.bulletFill.style) r.bulletFill.style.width = `${used}%`;
  const burst = m.window_hours === 5;
  const hasPeak = burst && Number.isFinite(m.today_peak);
  show(r.nowLabel, burst);
  show(r.peakLane, hasPeak);
  if (burst) setText(r.nowLabel, `Now · ${fmtPct(used)}`);
  if (hasPeak) {
    setText(r.peakLabel, `Highest today · ${fmtPct(m.today_peak)}`);
    r.peakFill.style.width = `${Math.min(100, Math.max(0, m.today_peak))}%`;
    r.peakLane.className = 'peak-lane ' + toneFor(100 - m.today_peak);
  }
  const proj = m.pace?.projected_used_percent;
  const hasProj = typeof proj === 'number' && Number.isFinite(proj) && proj > used;
  show(r.bulletProj, hasProj);
  if (hasProj) {
    if (r.bulletProj.style) r.bulletProj.style.width = `${Math.min(100, proj)}%`;
    r.bulletProj.className = proj > 100 ? 'bullet-proj over' : 'bullet-proj';
  }
  const tiersList = tiers || [];
  const tierKey = JSON.stringify(tiersList);
  if (r.bulletTierKey !== tierKey) {
    r.bulletTierKey = tierKey;
    r.bulletZones.replaceChildren();
    r.peakZones.replaceChildren();
    r.legend.replaceChildren();
    r.tierMarks = tiersList.map(t => {
      const tick = mk('span', 'bullet-zone');
      tick.style.left = `${t.max_pct}%`;
      if (!t.excluded_metrics?.includes(m.id)) r.bulletZones.appendChild(tick);
      const result = mk('span', 'result');
      result.title = tick.title = `${t.name} plan ($${t.price}/mo) has a limit of ${t.max_pct}% of this plan’s allowance.`;
      if (t.excluded_metrics?.includes(m.id)) result.title = 'Fable on the Pro plan would use pay-as-you-go credits.';
      if (t.estimated) result.title = tick.title = `Assumed weekly limit: ${t.max_pct}%.`;
      add(r.legend, add(mk('li'), result));
      const peakTick = mk('span', 'peak-tick');
      if (burst && !t.excluded_metrics?.includes(m.id)) {
        peakTick.title = tick.title;
        peakTick.style.left = tick.style.left;
        r.peakZones.appendChild(peakTick);
      }
      return { tick, peakTick, label: result };
    });
  }
  show(r.legend, tiersList.length > 0);
  tiersList.forEach((t, i) => {
    const peak = m.window_hours === 5 ? m.today_peak : null;
    let result;
    if (t.excluded_metrics?.includes(m.id)) result = `${t.name} plan would need paid credits to cover same Fable usage`;
    else if (used >= t.max_pct) result = `${t.name} plan would’ve run out by now`;
    else if (Number.isFinite(peak) && peak >= t.max_pct) result = `${t.name} plan would’ve run out today`;
    else if (proj > t.max_pct) result = `${t.name} plan would likely run out before reset`;
    else if (proj === t.max_pct) result = `${t.name} plan would likely run out at reset`;
    else if (Number.isFinite(proj)) {
      result = m.id === 'claude.week_fable'
        ? `${t.name} plan would likely cover your Fable usage`
        : `${t.name} plan would likely last until reset`;
    } else if (Number.isFinite(peak)) result = `${t.name} plan would’ve covered today’s peak`;
    else result = `${t.name} plan would’ve lasted so far`;
    const { tick, peakTick, label } = r.tierMarks[i];
    if (burst) result += ` (${t.max_pct}% limit)`;
    if (t.estimated) result += ` (assuming ${t.max_pct}% weekly)`;
    const hitsLimit = t.excluded_metrics?.includes(m.id) || used >= t.max_pct || (Number.isFinite(peak) && peak >= t.max_pct) || (Number.isFinite(proj) && proj >= t.max_pct);
    const tone = hitsLimit ? 'caution' : 'fits';
    tick.className = 'bullet-zone ' + tone;
    peakTick.className = 'peak-tick ' + tone;
    label.className = 'result ' + tone;
    setText(label, result);
  });
}

function updateMetric(r, m, tiers) {
  setText(r.label, LABELS[m.id] || m.label);
  if (r.label.title !== undefined) r.label.title = m.models || '';
  const gone = m.status === 'unavailable';
  const reset = !gone && passed(m);
  const ok = !gone && !reset;
  const stale = ok && m.status === 'stale';
  const cls = ok ? `metric ${toneFor(100 - m.used_percent)}${stale ? ' stale' : ''}` : 'metric idle';
  if (r.root.className !== cls) r.root.className = cls;
  show(r.badge, stale);
  if (ok) {
    const used = typeof m.used_percent === 'number' ? m.used_percent : 100 - m.remaining_percent;
    const used1 = Math.round(Math.min(100, Math.max(0, used)) * 10) / 10;
    const left1 = Math.round((100 - used1) * 10) / 10;

    setText(r.value, fmtPct(used1) + ' used');
    setText(r.caption, fmtPct(left1) + ' left');
    show(r.right, Boolean(m.resets_at));
    setText(r.cd, m.resets_at ? 'Resets in ' + resetsIn(Date.parse(m.resets_at) - Date.now()) : '');
    setText(r.until, m.resets_at ? `${fmtDateTime.format(new Date(m.resets_at))} ET` : '');
    if (r.cd.title !== undefined) r.cd.title = m.resets_display ? `Resets ${m.resets_display}` : '';
    if (r.until.title !== undefined) r.until.title = m.resets_display ? `Resets ${m.resets_display}` : '';
    const bits = [];
    if (used >= 100) bits.push('Current plan limit reached');
    if (m.window_hours === 5) {
      if (m.today_peak == null) bits.push('No 5-hour peak recorded today');
    } else if (m.pace?.projected_used_percent > 100) {
      if (used < 100) bits.push('Likely to run out before reset');
    } else if (m.pace?.projected_used_percent != null) {
      bits.push(`${Math.round(m.pace.projected_used_percent)}% projected by reset`);
    }
    if (m.window_hours === 168 && !m.pace && !stale) bits.push('No estimate for this week yet');
    if (m.window_hours === 168 && m.pace?.projected_used_percent === null) bits.push('Too early to estimate this week’s usage');
    setText(r.meta, bits.join(' · '));
    r.meta.base = m.pace?.projected_used_percent > 100 ? 'meta pace-fast' : 'meta';
    show(r.meta, bits.length > 0);
    updateBullet(r, m, tiers);
    setText(r.note, stale ? m.reason || '' : '');
    show(r.note, stale && Boolean(m.reason));
    return;
  }
  
  
  show(r.legend, false);
  show(r.right, false);
  show(r.meta, false);
  show(r.bullet, false);
  setText(r.cd, '');
  setText(r.until, '');
  if (r.cd.title !== undefined) r.cd.title = '';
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
  const head = mk('div', 'panel-head');
  r.fit = mk('p', 'small');
  show(r.fit, false);
  const mark = mk('span', 'provider-mark', { antigravity: '✦', claude: '✳', codex: '◎' }[p.provider]);
  mark.setAttribute?.('aria-hidden', 'true');
  const price = add(mk('p', 'price'), mk('strong', '', '$' + p.price), mk('span', '', '/mo'));
  add(head, mark, mk('h2', '', p.title), price);
  add(r.root, head);
  r.metrics = add(mk('div', 'metrics'));
  r.held = mk('ul', 'held');
  r.heldKey = null;
  add(r.root, r.metrics, r.fit);

  add(r.root, r.held);
  return r;
}

// Use-by date for a held reset: "Dec 26" or "Mar 9" within the next 300 days, "Mar 9, 2028" further out.
// The full New York time is in the tooltip.
const fmtDay = new Intl.DateTimeFormat('en-US', { timeZone: NY, month: 'short', day: 'numeric' });
const fmtDayYear = new Intl.DateTimeFormat('en-US', { timeZone: NY, month: 'short', day: 'numeric', year: 'numeric' });
function useBy(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  return (t - Date.now() < 300 * 86400e3 ? fmtDay : fmtDayYear).format(new Date(t));
}

// Renewal day, a calendar day ("2027-01-14") with no time, so it is formatted as given.
const fmtRenew = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
function renewParts(day) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day || '');
  if (!m) return null;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const [ty, tm, td] = dayKey.format(new Date()).split('-').map(Number);
  const days = Math.round((t - Date.UTC(ty, tm - 1, td)) / 86400e3);
  const date = fmtRenew.format(new Date(t)).replace(/^(\w+),/, '$1');
  const left = days <= 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`;
  return { date, left };
}

// Resets the plan has granted and not yet used, one line per kind, then the plan's renewal,
// under the rows (on phones, beside the card title):
//   3 Fable resets                    use by Mar 9
//   Renews                Thu Jan 14, in 31 days
// Reset lines are hidden when the source reports none, or has not said.
function formatOverage(ov) {
  if (!ov || typeof ov !== 'object') return null;
  if ('used_dollars' in ov) {
    if (!ov.enabled) return { left: 'Extra usage', right: 'off' };
    const u = `$${ov.used_dollars.toFixed(2)}`;
    return { left: 'Extra usage', right: 'on · ' + (ov.limit_dollars != null ? `${u} / $${ov.limit_dollars}` : u) };
  }
  if ('balance_dollars' in ov) {
    if (ov.unlimited) return { left: 'Credits', right: 'unlimited' };
    return { left: 'Credits', right: ov.enabled ? `$${ov.balance_dollars.toFixed(2)}` : 'none' };
  }
  return null;
}

function updateHeld(pr, p) {
  const list = (p.resets || []).filter((x) => x.count > 0 && !(x.expires_at && Date.parse(x.expires_at) <= Date.now()));
  const overage = formatOverage(p.overage);
  const renew = renewParts(p.renews_on);
  const key = JSON.stringify([
    list.map((x) => [x.name, x.count, x.expires_at, Boolean(x.expiring_soon), useBy(x.expires_at)]),
    overage,
    renew,
  ]);
  if (key === pr.heldKey) return;
  pr.heldKey = key;
  pr.held.replaceChildren();
  if (renew) {
    const when = mk('p', 'caption');
    add(when, document.createTextNode(renew.date), mk('span', 'use', `, ${renew.left}`));
    add(pr.held, add(mk('li', 'renew'), mk('p', 'held-what', 'Renews'), when));
  }
  for (const x of list) {
    const what = mk('p', 'held-what');
    add(what, mk('strong', '', String(x.count)), document.createTextNode(` ${x.name}${x.count === 1 ? '' : 's'}`));
    const when = mk('p', x.expiring_soon ? 'caption expiring' : 'caption');
    if (x.expires_at) {
      if (x.expiring_soon) {
        when.textContent = `use in ${resetsIn(Date.parse(x.expires_at) - Date.now())}`;
      } else {
        add(when, mk('span', 'use', 'use '), document.createTextNode(`by ${useBy(x.expires_at)}`));
      }
    }
    if (x.expires_display) when.title = `Expires ${x.expires_display}`;
    add(pr.held, add(mk('li', x.expiring_soon ? 'expiring-row' : ''), what, when));
  }
  if (overage) {
    add(pr.held, add(mk('li', 'footer-meta'), mk('p', 'held-what', overage.left), mk('p', 'caption', overage.right)));
  }
  show(pr.held, list.length > 0 || Boolean(overage) || Boolean(renew));
}

function render(data, delayed) {
  const providers = data.providers.map(p => p.provider === 'antigravity'
    ? { ...p, metrics: p.metrics.filter(m => m.window_hours !== 5) }
    : p);
  const key = providers.map((p) => `${p.provider}:${p.title}:${p.price}:${p.metrics.map((m) => m.id).join(',')}`).join('|');
  if (key !== panelOrder) {
    panelOrder = key;
    refs.clear();
    panelRefs.clear();
    panels.replaceChildren();
    providers.forEach((p, pi) => {
      const pr = buildPanel(p);
      panelRefs.set(p.provider, pr);
      p.metrics.forEach((m) => {
        const r = buildMetric();
        refs.set(m.id, r);
        add(pr.metrics, r.root);
      });
      add(panels, pr.root);
    });
  }
  for (const p of providers) for (const m of p.metrics) updateMetric(refs.get(m.id), m, p.tiers);
  providers.forEach((p, pi) => updateHeld(panelRefs.get(p.provider), p));
  if (spend) setText(spend, '$' + providers.reduce((sum, p) => sum + p.price, 0) + '/mo total');
  const secs = providers.map((p) => p.interval_sec).filter((n) => n > 0);
  if (secs.length) {
    const lo = Math.min(...secs), hi = Math.max(...secs);
    setText(checks, lo === hi ? `Checks every ${every(lo)}` : `Checks every ${every(lo)} to ${every(hi)}`);
  }
  // Use the newest observation among the visible rows.
  // A row whose own reading is older shows its Stale badge and reason.
  let newest = null;
  for (const p of providers) {
    for (const m of p.metrics) {
      if (m.observed_at && (!newest || Date.parse(m.observed_at) > Date.parse(newest.observed_at))) newest = m;
    }
  }
  const stamp = newest ? `Last updated ${newest.observed_display}` : 'Awaiting first reading';
  setText(updated, delayed ? `Refresh delayed · ${stamp}` : stamp);
  const notes = providers.filter((p) => p.freshness_note).map((p) => `${p.title}: ${p.freshness_note}`);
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

let lastHist = null;

function renderVerdict(h) {
  if (!h || !Array.isArray(h.providers)) return;
  for (const p of h.providers) {
    const panel = panelRefs.get(p.provider);
    if (!panel) continue;
    const v = p.verdict;
    if (!v || v.status === 'collecting') {
      setText(panel.fit, '');
      show(panel.fit, false);
    } else {
      const txt = v.status === 'downgrade' && v.savings ? `${v.label} · you’d save $${v.savings}/mo` : v.label;
      setText(panel.fit, txt || '');
      show(panel.fit, Boolean(txt));
    }
  }
}

let last = null;
async function readEndpoint(url) {
  try {
    const response = await fetch(url, { cache: 'no-store', credentials: 'same-origin' });
    if (response.status === 401) location.reload();
    if (response.ok) return await response.json();
  } catch { /* Retry at the next refresh. */ }
  return null;
}

async function load() {
  await Promise.all([
    readEndpoint('/api/usage').then(data => {
      if (data) last = data;
      if (last) {
        render(last, !data);
        renderVerdict(lastHist);
      } else {
        setText(updated, 'Refresh delayed');
        panels.replaceChildren(mk('p', 'small', 'Usage unavailable. Retrying in a minute.'));
      }
    }),
    readEndpoint('/api/history').then(data => {
      if (data) lastHist = data;
      renderVerdict(lastHist);
    }),
  ]);
}
load();
setInterval(load, 60000);
