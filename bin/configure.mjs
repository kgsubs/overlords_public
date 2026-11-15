#!/usr/bin/env node
// Helper for install.sh and serve-on-domain.sh.
//   init [port]        detect providers, write the config file if there is none (or set its port), print what was found
//   get <key>          print one setting (port, host, mode, publicOrigin)
//   dirs               print the config and state folders, one per line
//   set-origin <url>   switch to server mode with this public address
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PORT, configDir, defaultConfigFile, stateDir } from '../src/config.mjs';
import { writeFileAtomic } from '../src/password.mjs';
import { findCodex, readClaudeCredentials } from '../src/sources.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = defaultConfigFile();

function readConfig() {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}
function writeConfig(cfg) {
  writeFileAtomic(file, JSON.stringify(cfg, null, 2) + '\n', 0o600, 0o700);
}

function detect() {
  const found = { claude: { ok: false, reason: '' }, codex: { ok: false, reason: '' } };
  try {
    readClaudeCredentials();
    found.claude.ok = true;
  } catch (e) {
    found.claude.reason = e.message;
  }
  if (!findCodex()) {
    found.codex.reason = 'the Codex program was not found';
  } else {
    try {
      execFileSync(process.execPath, [path.join(repo, 'collectors', 'codex.mjs')], { timeout: 45000, stdio: ['ignore', 'ignore', 'pipe'] });
      found.codex.ok = true;
    } catch (e) {
      const line = String(e.stderr ?? '').split(/\r?\n/).find((l) => l.trim()) ?? '';
      found.codex.reason = line.replace(/^codex collector: /, '').slice(0, 200) || 'Codex did not answer';
    }
  }
  return found;
}

const [cmd, arg] = process.argv.slice(2);
if (cmd === 'init') {
  let port;
  if (arg !== undefined) {
    port = Number.parseInt(arg, 10);
    if (!(port > 0 && port < 65536) || String(port) !== arg) {
      console.error('The port must be a number from 1 to 65535.');
      process.exit(1);
    }
  }
  const found = detect();
  for (const id of ['claude', 'codex']) {
    console.log(found[id].ok ? `${id}: found` : `${id}: not available (${found[id].reason})`);
  }
  const existing = readConfig();
  if (existing) {
    if (port !== undefined && existing.port !== port) {
      existing.port = port;
      writeConfig(existing);
      console.log(`Config file updated with port ${port}: ${file}`);
    } else {
      console.log(`Config file kept as it is: ${file}`);
    }
  } else {
    if (!found.claude.ok && !found.codex.ok) {
      console.error('Neither Claude Code nor Codex is signed in on this computer. Sign in to one of them, then run this again.');
      process.exit(1);
    }
    writeConfig({
      providers: { claude: found.claude.ok, codex: found.codex.ok },
      port: port ?? DEFAULT_PORT,
      host: '127.0.0.1',
      mode: 'local',
    });
    console.log(`Config file written: ${file}`);
  }
} else if (cmd === 'get') {
  const v = (readConfig() || { port: DEFAULT_PORT, host: '127.0.0.1', mode: 'local' })[arg];
  if (v !== undefined) console.log(v);
} else if (cmd === 'dirs') {
  console.log(configDir());
  console.log(stateDir());
} else if (cmd === 'set-origin') {
  const cfg = readConfig();
  if (!cfg || !/^https:\/\/[A-Za-z0-9.-]+$/.test(arg || '')) {
    console.error('Need an existing config file and an address like https://usage.example.com');
    process.exit(1);
  }
  cfg.mode = 'server';
  cfg.publicOrigin = arg;
  writeConfig(cfg);
  console.log(`Config file updated: ${file}`);
} else {
  console.error('Usage: configure.mjs init [port] | get <key> | dirs | set-origin <https://domain>');
  process.exit(2);
}
