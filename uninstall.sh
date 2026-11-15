#!/bin/sh
# Stops Overlords and removes its start-at-login entry.
# Your settings and readings are kept unless you add --purge.
set -eu

DIR=$(cd "$(dirname "$0")" && pwd)
OS=$(uname -s)
PURGE=0
[ "${1:-}" = "--purge" ] && PURGE=1
say() { printf '%s\n' "$*"; }

if [ "$OS" = "Linux" ]; then
  if command -v systemctl >/dev/null 2>&1; then
    systemctl --user disable --now overlords.service >/dev/null 2>&1 || true
  fi
  rm -f "$HOME/.config/systemd/user/overlords.service"
  if command -v systemctl >/dev/null 2>&1; then
    systemctl --user daemon-reload >/dev/null 2>&1 || true
    systemctl --user reset-failed overlords.service >/dev/null 2>&1 || true
  fi
  say "Removed the systemd user service."
  if [ -e /etc/nginx/sites-available/overlords.conf ] || [ -e /etc/nginx/sites-enabled/overlords.conf ]; then
    say "The nginx site for your domain is still in place. To remove it, run:"
    say "sudo rm -f /etc/nginx/sites-enabled/overlords.conf /etc/nginx/sites-available/overlords.conf"
    say "sudo nginx -t && sudo systemctl reload nginx"
  fi
else
  PLIST="$HOME/Library/LaunchAgents/overlords.plist"
  launchctl bootout "gui/$(id -u)" "$PLIST" >/dev/null 2>&1 || true
  rm -f "$PLIST"
  say "Removed the launchd agent."
fi

CONFIG_DIR=$(node "$DIR/bin/configure.mjs" dirs | sed -n 1p)
STATE_DIR=$(node "$DIR/bin/configure.mjs" dirs | sed -n 2p)
if [ "$PURGE" = 1 ]; then
  rm -rf "$CONFIG_DIR" "$STATE_DIR"
  say "Removed settings, password and readings."
else
  say "Kept your settings and readings in $CONFIG_DIR and $STATE_DIR."
  say "Add --purge to remove them too."
fi
say "You can now delete this folder."
