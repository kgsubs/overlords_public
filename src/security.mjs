// Login throttling and CSRF origin check.
export class Throttle {
  constructor(now = Date.now) {
    this.now = now;
    this.ips = new Map();
    this.global = [];
    this.globalBlockedUntil = 0;
    this.ipLimit = 5;
    this.ipWindow = 15 * 60 * 1000;
    this.globalLimit = 50;
    this.globalWindow = 3600 * 1000;
    this.globalBlock = 15 * 60 * 1000;
    this.pending = new Map();
    this.pendingAll = 0;
  }
  recent(ip) {
    const t = this.now();
    const list = (this.ips.get(ip) || []).filter((x) => t - x < this.ipWindow);
    if (list.length) this.ips.set(ip, list);
    else this.ips.delete(ip);
    return list;
  }
  // Checks still being verified count too, so parallel tries cannot skip the limit.
  blocked(ip) {
    const t = this.now();
    if (t < this.globalBlockedUntil) return true;
    this.global = this.global.filter((x) => t - x < this.globalWindow);
    if (this.global.length + this.pendingAll >= this.globalLimit) return true;
    return this.recent(ip).length + (this.pending.get(ip) || 0) >= this.ipLimit;
  }
  begin(ip) {
    if (this.blocked(ip)) return false;
    this.pending.set(ip, (this.pending.get(ip) || 0) + 1);
    this.pendingAll++;
    return true;
  }
  end(ip) {
    const n = (this.pending.get(ip) || 0) - 1;
    if (n > 0) this.pending.set(ip, n);
    else this.pending.delete(ip);
    this.pendingAll = Math.max(0, this.pendingAll - 1);
  }
  fail(ip) {
    const t = this.now();
    const list = this.recent(ip);
    list.push(t);
    this.ips.set(ip, list);
    this.global = this.global.filter((x) => t - x < this.globalWindow);
    this.global.push(t);
    if (this.global.length >= this.globalLimit) {
      this.globalBlockedUntil = t + this.globalBlock;
      this.global = [];
    }
    if (this.ips.size > 5000) for (const k of this.ips.keys()) this.recent(k);
  }
}

export function originAllowed(headers, allowed) {
  const origin = headers.origin;
  if (typeof origin === 'string' && origin && origin !== 'null') return origin === allowed;
  const ref = headers.referer;
  if (typeof ref === 'string' && ref) {
    try {
      return new URL(ref).origin === allowed;
    } catch {
      return false;
    }
  }
  // Under Referrer-Policy: no-referrer, browsers send Origin "null" and no Referer on the page's own
  // form posts. Sec-Fetch-Site is set by the browser itself; only "same-origin" passes ("same-site"
  // would let other subdomains of the same site through).
  return headers['sec-fetch-site'] === 'same-origin';
}
