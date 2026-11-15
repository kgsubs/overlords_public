#!/bin/sh
# Optional: put Overlords on your own domain with a password and HTTPS. Linux only.
# Needs sudo, nginx and certbot, a password already set, and DNS for the domain pointing at this computer.
# Usage: ./serve-on-domain.sh [domain]
set -eu

DIR=$(cd "$(dirname "$0")" && pwd)
say() { printf '%s\n' "$*"; }
stop() { printf '%s\n' "$*" >&2; exit 1; }

[ "$(uname -s)" = "Linux" ] || stop "The server option is Linux only."
for tool in sudo nginx certbot node; do
  command -v "$tool" >/dev/null 2>&1 || stop "$tool is not installed. Install it first, then run this again."
done
CONFIG_DIR=$(node "$DIR/bin/configure.mjs" dirs | sed -n 1p)
[ -f "$CONFIG_DIR/config.json" ] || stop "Run ./install.sh first."
[ -f "$CONFIG_DIR/password.json" ] || stop "No password is set. Run: node $DIR/bin/set-password.mjs   then run this again."

DOMAIN=${1:-}
if [ -z "$DOMAIN" ]; then
  printf 'Domain to use (for example usage.example.com): '
  read -r DOMAIN
fi
echo "$DOMAIN" | grep -Eq '^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$' \
  || stop "That does not look like a domain name."

PORT=$(node "$DIR/bin/configure.mjs" get port)
CONF=overlords.conf
TMP=$(mktemp)
sed -e "s|@DOMAIN@|$DOMAIN|g" -e "s|@PORT@|$PORT|g" "$DIR/deploy/nginx/site.conf.template" > "$TMP"

sudo cp "$TMP" "/etc/nginx/sites-available/$CONF"
rm -f "$TMP"
sudo ln -sf "/etc/nginx/sites-available/$CONF" "/etc/nginx/sites-enabled/$CONF"
sudo nginx -t
sudo systemctl reload nginx
sudo certbot --nginx -d "$DOMAIN" --redirect

# Keep the user service running after you log out of this server.
sudo loginctl enable-linger "$(id -un)" || say "Could not turn on lingering; the page may stop when you log out."

node "$DIR/bin/configure.mjs" set-origin "https://$DOMAIN"
systemctl --user restart overlords.service 2>/dev/null || say "Restart the server by hand so it picks up the new settings."
say ""
say "Live: https://$DOMAIN"
