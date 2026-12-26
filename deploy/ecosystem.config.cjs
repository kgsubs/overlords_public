/* global __dirname, process */
// pm2 process file. Start with: fish /home/dev/repos/overlords/deploy/start.fish
const path = require('node:path');
const repo = path.resolve(__dirname, '..');
const logs = path.join(process.env.HOME || '/home/dev', '.pm2', 'logs');

module.exports = {
  apps: [
    {
      name: 'overlords',
      script: path.join(repo, 'server.mjs'),
      cwd: repo,
      env: {
        NODE_ENV: 'production',
        PORT: '8310',
        HOST: '127.0.0.1',
        PATH: '/home/dev/.local/bin:/usr/local/bin:/usr/bin:/bin',
      },
      autorestart: true,
      max_memory_restart: '200M',
      out_file: path.join(logs, 'overlords-out.log'),
      error_file: path.join(logs, 'overlords-error.log'),
      merge_logs: true,
      time: true,
    },
  ],
};
