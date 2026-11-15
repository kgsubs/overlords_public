// Finds the two things the collectors need: Claude Code's sign-in token and the Codex program.
// Used by the collectors and by the installer. Never prints a token.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CRED_FILE = () => path.join(os.homedir(), '.claude', '.credentials.json');
const KEYCHAIN_SERVICE = 'Claude Code-credentials';

// Returns { accessToken, expiresAt }. Throws an Error with a plain reason.
export function readClaudeCredentials() {
  let doc = null;
  try {
    doc = JSON.parse(fs.readFileSync(CRED_FILE(), 'utf8'));
  } catch { /* try the Keychain on macOS */ }
  if (!doc && process.platform === 'darwin') {
    try {
      const out = execFileSync('security', ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-w'], {
        encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'],
      });
      doc = JSON.parse(out);
    } catch { /* fall through */ }
  }
  if (!doc) {
    throw new Error(process.platform === 'darwin'
      ? 'could not read the Claude Code sign-in from its file or the Keychain; is Claude Code signed in as this user?'
      : 'could not read the Claude Code sign-in file; is Claude Code signed in as this user?');
  }
  const cred = doc.claudeAiOauth;
  if (!cred || typeof cred.accessToken !== 'string' || cred.accessToken.length === 0) {
    throw new Error('Claude Code is not signed in to a Claude account on this machine');
  }
  return { accessToken: cred.accessToken, expiresAt: cred.expiresAt };
}

// Looks for the Codex program on PATH, then in the usual install folders.
export function findCodex(env = process.env) {
  const dirs = String(env.PATH || '').split(path.delimiter).filter(Boolean);
  dirs.push(path.join(os.homedir(), '.local', 'bin'), '/usr/local/bin', '/opt/homebrew/bin', '/usr/bin');
  for (const d of dirs) {
    const p = path.join(d, 'codex');
    try {
      fs.accessSync(p, fs.constants.X_OK);
      if (fs.statSync(p).isFile()) return p;
    } catch { /* next */ }
  }
  return null;
}
