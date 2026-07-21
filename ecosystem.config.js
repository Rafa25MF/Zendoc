'use strict';

module.exports = {
    apps: [
        {
            name: 'zendoc-api',
            script: 'server.js',
            // WhatsApp sessions and the JSON development fallback are process-local.
            // Scale only after moving both concerns to dedicated shared services.
            instances: 1,
            exec_mode: 'fork',
            max_memory_restart: '1G',
            env: {
                NODE_ENV: 'production',
                PORT: 3000
            },
            env_production: {
                NODE_ENV: 'production'
            },
            wait_ready: true,
            listen_timeout: 10000,
            kill_timeout: 5000,
            log_date_format: 'YYYY-MM-DD HH:mm:ss',
            error_file: './logs/pm2-error.log',
            out_file: './logs/pm2-out.log',
            merge_logs: true
        }
    ]
};
