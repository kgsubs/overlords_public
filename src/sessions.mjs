import crypto from 'node:crypto';
import fs from 'node:fs';
import { writeFileAtomic } from './password.mjs';

export const SESSION_MS = 30 * 24 * 3600 * 1000;
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');

export class SessionStore {
  constructor(file, now = Date.now) {
    this.file = file;
    this.now = now;
    this.map = new Map();
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const [k, v] of Object.entries(raw || {})) {
        if (v && typeof v.exp === 'number' && typeof v.fp === 'string') this.map.set(k, v);
      }
    } catch { /* none yet */ }
    this.prune();
  }
  prune() {
    const t = this.now();
    for (const [k, v] of this.map) if (v.exp <= t) this.map.delete(k);
  }
  save() {
    if (!this.file) return;
    writeFileAtomic(this.file, JSON.stringify(Object.fromEntries(this.map)));
  }
  create(fp) {
    this.prune();
    const token = crypto.randomBytes(32).toString('base64url');
    this.map.set(sha(token), { exp: this.now() + SESSION_MS, fp });
    this.save();
    return token;
  }
  validate(token, fp) {
    if (typeof token !== 'string' || !token || !fp) return false;
    const key = sha(token);
    const s = this.map.get(key);
    if (!s) return false;
    if (s.exp <= this.now()) {
      this.map.delete(key);
      this.save();
      return false;
    }
    return s.fp === fp;
  }
  destroy(token) {
    if (typeof token === 'string' && this.map.delete(sha(token))) this.save();
  }
}
