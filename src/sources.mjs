// Finds what the collectors need: Claude Code's sign-in token and the claude, codex and agy programs.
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
  // expiresAt: when this access token stops working (Claude Code renews it when it runs).
  // loginEndsAt: when the sign-in itself ends; after that only "claude auth login" helps.
  return { accessToken: cred.accessToken, expiresAt: cred.expiresAt, loginEndsAt: cred.refreshTokenExpiresAt };
}

// Looks for a program: the given setting (for example CODEX_BIN) if set, else PATH, else the usual install folders.
export function findProgram(name, envVar, env = process.env) {
  if (envVar && env[envVar]) return env[envVar];
  const dirs = String(env.PATH || '').split(path.delimiter).filter(Boolean);
  dirs.push(path.join(os.homedir(), '.local', 'bin'), '/usr/local/bin', '/opt/homebrew/bin', '/usr/bin');
  for (const d of dirs) {
    const p = path.join(d, name);
    try {
      fs.accessSync(p, fs.constants.X_OK);
      if (fs.statSync(p).isFile()) return p;
    } catch { /* next */ }
  }
  return null;
}

export const findCodex = (env = process.env) => findProgram('codex', 'CODEX_BIN', env);
export const findClaude = (env = process.env) => findProgram('claude', 'CLAUDE_BIN', env);
export const findAgy = (env = process.env) => findProgram('agy', 'AGY_BIN', env);
