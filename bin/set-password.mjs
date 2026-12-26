#!/usr/bin/env node
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { writePasswordFile } from '../src/password.mjs';

export function readHidden(prompt, input = process.stdin, output = process.stdout) {
  return new Promise((resolve, reject) => {
    let buf = [];
    output.write(prompt);
    input.setRawMode(true);
    input.resume();
    const finish = () => {
      input.setRawMode(false);
      input.pause();
      input.removeListener('data', onData);
      output.write('\n');
    };
    const onData = (chunk) => {
      for (const ch of chunk.toString('utf8')) {
        if (ch === '\u0003') {
          finish();
          reject(new Error('cancelled'));
          return;
        }
        if (ch === '\r' || ch === '\n') {
          finish();
          resolve(buf.join(''));
          return;
        }
        if (ch === '\u007f' || ch === '\b') buf.pop();
        else if (ch >= ' ') buf.push(ch);
      }
    };
    input.on('data', onData);
  });
}

async function main() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error('Run this in a real terminal.');
    process.exit(1);
  }
  const file = process.env.PASSWORD_FILE || path.join(os.homedir(), '.config/overlords/password.json');
  let a;
  let b;
  try {
    a = await readHidden('New dashboard password:');
    b = await readHidden('Again:');
  } catch {
    console.error('Cancelled.');
    process.exit(130);
  }
  if (!a) { console.error('Password cannot be empty.'); process.exit(1); }
  if (a !== b) { console.error('The two entries do not match.'); process.exit(1); }
  await writePasswordFile(file, a);
  console.log('Password saved.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
