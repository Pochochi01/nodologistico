/**
 * PM2 — NodoLogistico API.
 *   pm2 start deploy/ecosystem.config.cjs --env production && pm2 save
 *
 * ONE instance (fork, no cluster): the realtime event bus (SSE), the public rate limits and the
 * micro-cache live in the process memory. With several instances, events would not reach every user.
 * The configuration is read from server/.env (dotenv); NODE_ENV=production enables the startup checks.
 */
module.exports = {
  apps: [{
    name: 'nodologistico-api',
    cwd: `${__dirname}/../server`,
    script: 'src/index.js',
    exec_mode: 'fork',
    instances: 1,
    env_production: { NODE_ENV: 'production' },
    wait_ready: true,          // the API sends 'ready' when it really listens
    listen_timeout: 15000,
    kill_timeout: 12000,       // > graceful shutdown (10 s): closes SSE and the DB pool
    max_memory_restart: '600M',
    autorestart: true,
    exp_backoff_restart_delay: 200,
    time: true,
    merge_logs: true,
    out_file: `${__dirname}/../server/logs/pm2-out.log`,
    error_file: `${__dirname}/../server/logs/pm2-error.log`,
  }],
};
