#!/usr/bin/env fish
# One-time sudo steps for overlords.keigowda.com. Run once: fish /home/dev/repos/overlords/deploy/enable.fish
# Needs the app already running on 127.0.0.1:8310 (deploy/start.fish) and DNS for overlords.keigowda.com pointing here.
set repo /home/dev/repos/overlords
set conf overlords.keigowda.com.conf

sudo cp $repo/deploy/nginx/$conf /etc/nginx/sites-available/$conf; or exit 1
sudo ln -sf /etc/nginx/sites-available/$conf /etc/nginx/sites-enabled/$conf; or exit 1
sudo nginx -t; or exit 1
sudo systemctl reload nginx; or exit 1
sudo certbot --nginx -d overlords.keigowda.com --non-interactive --redirect; or exit 1
echo "Live: https://overlords.keigowda.com"
