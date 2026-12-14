# Overlords

A small page you host yourself that shows how much of your Claude, ChatGPT Codex and Google Antigravity limits is left, when each one resets, and how many free limit resets you hold.

## How to use

1. You need Linux or a Mac, Node 20 or newer, and at least one of these signed in: Claude Code, the Codex CLI, the Antigravity CLI (`agy`).
2. Clone this repo and run `./install.sh` in the folder.
3. Open http://127.0.0.1:8310. It updates every 5 minutes.
4. Optional, Linux only: to put it on your own domain with a password, run `node bin/set-password.mjs`, then `./serve-on-domain.sh`.
5. To update, pull and run `./install.sh` again. It turns on any provider it now finds and keeps your other choices.
6. To remove it, run `./uninstall.sh` (add `--purge` to also delete your settings).

## What it looks like

<img src="screenshots/dashboard.png" width="320" alt="Overlords dashboard">

## What you get

- Percent left and time until reset for every limit, per provider, with a ring coloured by what is left: green, blue, orange, then red under 15%.
- Held limit resets: Claude's (for example Fable resets) and Codex's free resets, with how many and when they expire.
- Light and dark mode, and a layout that keeps everything on one screen from phone to desktop.
- Reads the sign-ins Claude Code, Codex and Antigravity already have. Nothing is sent anywhere else.
- No dependencies beyond Node. Starts on login and restarts if it stops.
- Details on how the numbers are read: [docs/data-sources.md](docs/data-sources.md). Tests: `node --test tests/`.

## Good to know

- None of the providers documents the answers this reads; they are the same ones their own apps and CLIs read, so a provider update can break a figure until the collector is updated.
- If you use Claude only through the desktop app, the Claude collector keeps Claude Code's sign-in fresh by running `claude -p /usage` about 3 times a day. That command makes no model call and costs nothing.
- Keep the 5-minute interval for Claude: its usage service is rate limited.

## License

MIT. See [LICENSE](LICENSE).
