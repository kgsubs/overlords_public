# Overlords

A small page you host yourself that shows how much of your Claude and ChatGPT Codex weekly limits is left, and when each one resets.

## How to use

1. You need Linux or a Mac, Node 20 or newer, and Claude Code or the Codex CLI signed in (or both).
2. Clone this repo and run `./install.sh` in the folder.
3. Open http://127.0.0.1:8310. It updates every 5 minutes.
4. Optional, Linux only: to put it on your own domain with a password, run `node bin/set-password.mjs`, then `./serve-on-domain.sh`.
5. To remove it, run `./uninstall.sh` (add `--purge` to also delete your settings).

## What it looks like

<img src="screenshots/dashboard.jpg" width="320" alt="Overlords dashboard">

## What you get

- Percent left and time until reset for every weekly limit, per provider.
- Reads the sign-ins Claude Code and Codex already have. Nothing is sent anywhere else.
- No dependencies beyond Node. Starts on login and restarts if it stops.
- Details on how the numbers are read: [docs/data-sources.md](docs/data-sources.md). Tests: `node --test tests/`.
