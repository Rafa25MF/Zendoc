module.exports = {
  apps: [
    {
      name: 'zendoc-backup',
      script: './backend/tools/backup/backupService.js',
      cwd: process.cwd(),
      autorestart: true,
      max_memory_restart: '256M',
      env: {
        NODE_ENV: process.env.NODE_ENV || 'production'
      }
    }
  ]
};


