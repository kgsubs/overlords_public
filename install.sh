#!/bin/sh
# Overlords installer. Run it from the cloned folder: ./install.sh
#   --port N   use port N instead of 8310
#   --server   also put the page on your own domain with a password (Linux only)
set -eu

DIR=$(cd "$(dirname "$0")" && pwd)
OS=$(uname -s)
WANT_SERVER=0
WANT_PORT=""

say() { printf '%s\n' "$*"; }
stop() { printf '%s\n' "$*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --server) WANT_SERVER=1 ;;
    --port) [ $# -ge 2 ] || stop "--port needs a number."; WANT_PORT=$2; shift ;;
    --port=*) WANT_PORT=${1#--port=} ;;
    *) stop "Unknown option: $1. Use --port N or --server." ;;
  esac
  shift
done

case "$OS" in
  Linux|Darwin) ;;
  *) stop "This installer supports Linux and macOS only." ;;
esac
if [ "$WANT_SERVER" = 1 ] && [ "$OS" != "Linux" ]; then
  stop "The server option is Linux only. Run ./install.sh without --server."
fi
if [ "$WANT_SERVER" = 1 ]; then
  for tool in sudo nginx certbot; do
    command -v "$tool" >/dev/null 2>&1 || stop "The server option needs $tool, which is not installed. Install it, or run ./install.sh without --server."
  done
fi

# 1. Node 20 or newer
command -v node >/dev/null 2>&1 || stop "Node is not installed. Install Node 20 or newer from https://nodejs.org and run this again."
NODE=$(command -v node)
MAJOR=$(node -p 'process.versions.node.split(".")[0]')
[ "$MAJOR" -ge 20 ] || stop "Node $MAJOR is too old. Install Node 20 or newer and run this again."
say "Node $MAJOR found."

# 2. Detect providers and write the config file
if [ -n "$WANT_PORT" ]; then
  node "$DIR/bin/configure.mjs" init "$WANT_PORT"
else
  node "$DIR/bin/configure.mjs" init
fi
PORT=$(node "$DIR/bin/configure.mjs" get port)
CONFIG_DIR=$(node "$DIR/bin/configure.mjs" dirs | sed -n 1p)
STATE_DIR=$(node "$DIR/bin/configure.mjs" dirs | sed -n 2p)
mkdir -p "$STATE_DIR"
chmod 700 "$STATE_DIR"

SVC_PATH="$(dirname "$NODE")"
for prog in claude codex agy; do
  if command -v "$prog" >/dev/null 2>&1; then SVC_PATH="$SVC_PATH:$(dirname "$(command -v "$prog")")"; fi
done
SVC_PATH="$SVC_PATH:$HOME/.local/bin:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin"

fill() { # fill TEMPLATE OUTPUT
  sed -e "s|@NODE@|$NODE|g" -e "s|@DIR@|$DIR|g" -e "s|@PATH@|$SVC_PATH|g" \
      -e "s|@CONFIG_DIR@|$CONFIG_DIR|g" -e "s|@STATE_DIR@|$STATE_DIR|g" -e "s|@LOG@|$STATE_DIR/server.log|g" "$1" > "$2"
}

ours_running() {
  if [ "$OS" = "Linux" ]; then
    systemctl --user is-active --quiet overlords.service 2>/dev/null
  else
    launchctl print "gui/$(id -u)/overlords" >/dev/null 2>&1
  fi
}

# 3. Make sure the port is free (or already ours)
if node -e "require('net').connect($PORT,'127.0.0.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1))" 2>/dev/null; then
  ours_running || stop "Port $PORT is already in use by another program. Run ./install.sh --port with a free port, for example ./install.sh --port 8320"
fi

# 4. Register to start at login and restart on crash, then start it
if [ "$OS" = "Linux" ]; then
  command -v systemctl >/dev/null 2>&1 || stop "systemd was not found. Start it by hand with: npm start"
  UNIT_DIR="$HOME/.config/systemd/user"
  mkdir -p "$UNIT_DIR"
  fill "$DIR/deploy/overlords.service.in" "$UNIT_DIR/overlords.service"
  systemctl --user daemon-reload || stop "Could not talk to your systemd user session. Start it by hand with: npm start"
  systemctl --user enable overlords.service >/dev/null 2>&1 || stop "Could not enable the service. Start it by hand with: npm start"
  systemctl --user restart overlords.service || stop "Could not start the service. Start it by hand with: npm start"
  say "Registered with systemd (user): overlords.service"
else
  mkdir -p "$HOME/Library/LaunchAgents"
  PLIST="$HOME/Library/LaunchAgents/overlords.plist"
  fill "$DIR/deploy/overlords.plist.in" "$PLIST"
  launchctl bootout "gui/$(id -u)" "$PLIST" >/dev/null 2>&1 || true
  launchctl bootstrap "gui/$(id -u)" "$PLIST" || stop "Could not start the launchd agent. Start it by hand with: npm start"
  say "Registered with launchd: $PLIST"
fi

# 5. Wait for the page, then print the address
URL="http://127.0.0.1:$PORT"
i=0
until node -e "fetch('$URL/').then(()=>process.exit(0),()=>process.exit(1))" 2>/dev/null; do
  i=$((i + 1))
  [ "$i" -le 20 ] || stop "The server did not answer at $URL. Check the log, or try: npm start"
  sleep 1
done
say ""
say "Open: $URL"

if [ "$WANT_SERVER" = 1 ]; then
  exec "$DIR/serve-on-domain.sh"
fi
