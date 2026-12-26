import { execFile } from 'node:child_process';
import path from 'node:path';
import { PROVIDERS } from './config.mjs';
import { sanitizeStderr, validateCollectorOutput } from './validate.mjs';

export const TIMEOUT_MS = 45_000;
export const MAX_BUFFER = 64 * 1024;

function defaultRun(file) {
  return new Promise((resolve) => {
    execFile(process.execPath, [file], { timeout: TIMEOUT_MS, maxBuffer: MAX_BUFFER, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ err, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
    });
  });
}

// Runs each provider's collector on its own timer; never two copies of one provider at once.
export class Collectors {
  constructor({ dir, intervals, state, log = () => {}, run = defaultRun, now = Date.now }) {
    this.dir = dir;
    this.intervals = intervals;
    this.state = state;
    this.log = log;
    this.run = run;
    this.now = now;
    this.running = new Set();
    this.timers = new Map();
    this.stopped = false;
  }
  async runOnce(provider) {
    if (this.running.has(provider)) return { skipped: true };
    this.running.add(provider);
    const nowIso = () => new Date(this.now()).toISOString();
    try {
      const { err, stdout, stderr } = await this.run(path.join(this.dir, `${provider}.mjs`));
      if (err) {
        let reason;
        if (err.killed || err.signal) reason = 'Collector timed out or was stopped.';
        else if (/maxBuffer/i.test(String(err.code ?? err.message))) reason = 'Collector output was too large.';
        else reason = sanitizeStderr(stderr) || 'Collector failed.';
        this.state.applyFailure(provider, reason, nowIso());
        this.log(`collector ${provider} failed: ${reason}`);
        return { ok: false, reason };
      }
      let result;
      try {
        result = validateCollectorOutput(stdout, provider);
      } catch (e) {
        const reason = `Collector output rejected: ${e.message}.`;
        this.state.applyFailure(provider, reason, nowIso());
        this.log(`collector ${provider} failed: ${reason}`);
        return { ok: false, reason };
      }
      this.state.applySuccess(provider, result, nowIso());
      this.log(`collector ${provider} ok`);
      return { ok: true };
    } catch (e) {
      const reason = 'Collector could not be run.';
      try { this.state.applyFailure(provider, reason, nowIso()); } catch { /* keep going */ }
      this.log(`collector ${provider} failed: ${reason}`);
      return { ok: false, reason };
    } finally {
      this.running.delete(provider);
    }
  }
  start() {
    for (const provider of Object.keys(PROVIDERS)) {
      const loop = async () => {
        if (this.stopped) return;
        await this.runOnce(provider);
        if (this.stopped) return;
        const t = setTimeout(loop, this.intervals[provider] * 1000);
        this.timers.set(provider, t);
      };
      loop();
    }
  }
  stop() {
    this.stopped = true;
    for (const t of this.timers.values()) clearTimeout(t);
  }
}
