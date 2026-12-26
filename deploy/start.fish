#!/usr/bin/env fish
# Start or reload the dashboard under pm2. No sudo.
# Run from anywhere: fish /home/dev/repos/overlords/deploy/start.fish
set repo /home/dev/repos/overlords

cd $repo; or exit 1
pm2 startOrReload $repo/deploy/ecosystem.config.cjs --update-env; or exit 1
pm2 save; or exit 1
pm2 describe overlords | grep -E "status|restarts|uptime"
