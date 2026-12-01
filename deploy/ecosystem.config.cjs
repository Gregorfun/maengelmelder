// pm2-Konfiguration (Installation ohne Docker):  pm2 start deploy/ecosystem.config.cjs
module.exports = {
  apps: [{
    name: 'maengelmelder',
    script: 'server/index.js',
    cwd: __dirname + '/..',
    instances: 1, // SQLite: genau eine Instanz!
    exec_mode: 'fork',
    env: { NODE_ENV: 'production' },
    max_memory_restart: '400M',
  }],
};
