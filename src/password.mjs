import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const PARAMS = { N: 32768, r: 8, p: 3, keylen: 64 };
const MAXMEM = 128 * 1024 * 1024;

function scrypt(password, salt, p) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, p.keylen, { N: p.N, r: p.r, p: p.p, maxmem: MAXMEM }, (err, key) =>
      err ? reject(err) : resolve(key),
    );
  });
}

export async function hashPassword(password, params = PARAMS) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, params);
  return {
    algo: 'scrypt',
    N: params.N,
    r: params.r,
    p: params.p,
    keylen: params.keylen,
    salt: salt.toString('base64'),
    hash: key.toString('base64'),
  };
}

export async function verifyPassword(password, rec) {
  try {
    if (!rec || rec.algo !== 'scrypt' || typeof password !== 'string') return false;
    const expected = Buffer.from(rec.hash, 'base64');
    const key = await scrypt(password, Buffer.from(rec.salt, 'base64'), rec);
    return key.length === expected.length && crypto.timingSafeEqual(key, expected);
  } catch {
    return false;
  }
}

export function fingerprint(rec) {
  return crypto.createHash('sha256').update(`${rec.salt}:${rec.hash}`).digest('hex');
}

export function writeFileAtomic(file, data, mode = 0o600, dirMode = 0o700) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: dirMode });
  try { fs.chmodSync(dir, dirMode); } catch { /* not ours */ }
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, data, { mode });
  fs.chmodSync(tmp, mode);
  fs.renameSync(tmp, file);
}

export async function writePasswordFile(file, password) {
  const rec = await hashPassword(password);
  writeFileAtomic(file, JSON.stringify(rec) + '\n', 0o600, 0o700);
}

// Reads the password file, re-reading when its mtime changes.
export class PasswordStore {
  constructor(file) {
    this.file = file;
    this.mtime = -1;
    this.rec = null;
  }
  current() {
    let st;
    try {
      st = fs.statSync(this.file);
    } catch {
      this.mtime = -1;
      this.rec = null;
      return null;
    }
    const stamp = `${st.mtimeMs}:${st.size}:${st.ino}`;
    if (stamp !== this.mtime) {
      this.mtime = stamp;
      try {
        const rec = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        this.rec = rec && rec.algo === 'scrypt' && rec.salt && rec.hash ? rec : null;
      } catch {
        this.rec = null;
      }
    }
    return this.rec;
  }
}
