import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const SRC = fs.readFileSync(path.resolve(import.meta.dirname, '../private/dashboard.js'), 'utf8');

function node() {
  const n = { children: [], className: '', _text: '' };
  n.style = {}; n.addEventListener = () => {};
  n.appendChild = (c) => { n.children.push(c); return c; };
  n.replaceChildren = () => { n.children = []; };
  Object.defineProperty(n, 'textContent', { get: () => n._text + n.children.map((c) => ` ${c.textContent}`).join(''), set: (v) => { n._text = String(v); } });
  return n;
}

test('dashboard never shows a pre-reset percentage once the reset time passes, even when refresh fails', async () => {
  const ids = { panels: node(), updated: node(), checks: node(), details: node(), 'details-text': node() };
  const metric = { id: 'codex.week', label: 'Weekly limit', status: 'current', remaining_percent: 77, used_percent: 23,
    resets_at: new Date(Date.now() + 150).toISOString(), resets_display: 'soon', observed_display: 'now' };
  const data = { generated_display: 'now', providers: [{ provider: 'codex', title: 'ChatGPT Codex', freshness_note: '', interval_sec: 300, metrics: [metric] }] };
  let tick;
  let fetchImpl = async () => ({ ok: true, status: 200, json: async () => data });
  const ctx = vm.createContext({
    document: { getElementById: (id) => ids[id], createElement: () => node() },
    fetch: (...a) => fetchImpl(...a), setInterval: (fn) => { tick = fn; }, location: { reload() {} }, Date,
  });
  vm.runInContext(SRC, ctx);
  await new Promise((r) => setTimeout(r, 20));
  assert.match(ids.panels.textContent, /77%/);
  await new Promise((r) => setTimeout(r, 200));
  fetchImpl = async () => { throw new Error('offline'); };
  await tick();
  assert.doesNotMatch(ids.panels.textContent, /77%/);
  assert.match(ids.panels.textContent, /Reset/);
});
