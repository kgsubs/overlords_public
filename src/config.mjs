import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const APP = 'overlords';
export const DEFAULT_PORT = 8310;

// Providers and their panel titles, in display order. Metric ids come from the collectors.
export const PROVIDERS = [
  { id: 'antigravity', title: 'Google Antigravity' },
  { id: 'claude', title: 'Claude' },
  { id: 'codex', title: 'ChatGPT Codex' },
];

// Settings and password: OVERLORDS_CONFIG_DIR, else $XDG_CONFIG_HOME/overlords, else ~/.config/overlords.
export function configDir(env = process.env) {
  if (env.OVERLORDS_CONFIG_DIR) return env.OVERLORDS_CONFIG_DIR;
  return path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), APP);
}

// Readings and sign-ins: OVERLORDS_STATE_DIR, else $XDG_STATE_HOME/overlords, else ~/.local/state/overlords.
export function stateDir(env = process.env) {
  if (env.OVERLORDS_STATE_DIR) return env.OVERLORDS_STATE_DIR;
  return path.join(env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'), APP);
}

export const defaultConfigFile = (env = process.env) => env.CONFIG_FILE || path.join(configDir(env), 'config.json');
export const defaultPasswordFile = (env = process.env) => env.PASSWORD_FILE || path.join(configDir(env), 'password.json');

function intVal(v, dflt) {
  const n = Number.parseInt(v ?? '', 10);
  return Number.isFinite(n) && n > 0 && n < 65536 ? n : dflt;
}

export function isLoopback(host) {
  return host === '127.0.0.1' || host === 'localhost' || host === '::1';
}

function readFileConfig(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

// Order of precedence: environment, then the config file, then defaults.
export function loadConfig(env = process.env) {
  const configFile = defaultConfigFile(env);
  const file = readFileConfig(configFile);
  const port = intVal(env.PORT ?? file.port, DEFAULT_PORT);
  const host = env.HOST || (typeof file.host === 'string' && file.host) || '127.0.0.1';
  const mode = (env.MODE || file.mode) === 'server' ? 'server' : 'local';
  const flags = file.providers && typeof file.providers === 'object' ? file.providers : {};
  const enabled = env.PROVIDERS !== undefined
    ? env.PROVIDERS.split(',').map((s) => s.trim()).filter((s) => PROVIDERS.some((p) => p.id === s))
    // A provider missing from the file's list is on; running the installer again writes new ones in (see bin/configure.mjs).
    : PROVIDERS.filter((p) => flags[p.id] !== false).map((p) => p.id);
  const intervals = {};
  for (const p of PROVIDERS) intervals[p.id] = intVal(env[`${p.id.toUpperCase()}_INTERVAL_SEC`], 300);
  return {
    repo,
    configFile,
    port,
    host,
    mode,
    enabled,
    stateDir: stateDir(env),
    passwordFile: defaultPasswordFile(env),
    collectorDir: env.COLLECTOR_DIR || path.join(repo, 'collectors'),
    publicOrigin: env.PUBLIC_ORIGIN || (typeof file.publicOrigin === 'string' && file.publicOrigin) || `http://${host}:${port}`,
    intervals,
    failDelayMs: env.FAIL_DELAY_MS !== undefined ? Number(env.FAIL_DELAY_MS) : 500,
  };
}

// A plain sentence when the settings are unsafe, otherwise ''.
export function configProblem(cfg) {
  if (cfg.mode === 'local' && !isLoopback(cfg.host)) {
    return `Local mode has no password, so host must be 127.0.0.1 (it is "${cfg.host}"). Set mode to "server" and set a password, or change host.`;
  }
  return '';
}
