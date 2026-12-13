// ecosystem.config.js
// PM2 配置（Windows / Ubuntu 通用）
//
// 用法：
//   pm2 start ecosystem.config.js
//   pm2 restart suixin-notes
//   pm2 logs suixin-notes
//   pm2 stop suixin-notes
//
// 注意：入口使用独立的 server-pm2.js，而非 utils/bootstrap.js。
// bootstrap.js 依赖 require.main 判断，在 PM2 fork wrapper 下会失效导致进程空转重启。

const path = require('path');

module.exports = {
    apps: [
        {
            name: 'suixin-notes',
            // 专用入口：无条件拉起 server，依赖预检快速失败，无阻塞安装
            script: path.join(__dirname, 'server-pm2.js'),
            cwd: __dirname,
            instances: 1,
            exec_mode: 'fork',
            autorestart: true,
            watch: false,
            max_memory_restart: '512M',
            restart_delay: 2000,
            listen_timeout: 8000,   // 启动宽限期
            kill_timeout: 5000,
            env: {
                NODE_ENV: 'production',
                TZ: 'Asia/Shanghai'
            },
            error_file: path.join(__dirname, 'logs', 'pm2-error.log'),
            out_file: path.join(__dirname, 'logs', 'pm2-out.log'),
            log_date_format: 'YYYY-MM-DD HH:mm:ss Z'
        }
    ]
};
