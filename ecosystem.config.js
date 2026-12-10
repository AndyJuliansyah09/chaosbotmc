module.exports = {
  apps: [
    {
      name: 'botmc',
      script: 'launch-hybrid.cjs',
      node_args: '--max-old-space-size=384', // batasi heap V8
      max_memory_restart: '650M', // restart jika total memori proses melewati ini
      autorestart: true,
      exp_backoff_restart_delay: 5000,
      time: true,
      kill_timeout: 3000,
    },
  ],
};
