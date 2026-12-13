// ecosystem.config.js
// PM2 配置（Windows / Linux 通用，单文件双端可用）
//
// 用法：
//   pm2 start ecosystem.config.js
//   pm2 restart suixin-notes
//   pm2 logs suixin-notes
//   pm2 stop suixin-notes
//
// ⚠️ 不要手动改下面的路径！如需自定义日志目录（例如宝塔 /www/wwwlogs/pm2/xxx），
//    请用环境变量 PM2_LOG_DIR，而不是直接编辑本文件（手改容易漏括号导致语法错误）：
//      PM2_LOG_DIR=/www/wwwlogs/pm2/suixin_notes pm2 start ecosystem.config.js
//    想让它长期生效，写进 .env 即可（读取顺序：PM2_LOG_DIR 环境变量 → .env → 默认 logs/）。
//
// 跨平台说明：
//   - 路径统一用 path.join / __dirname，Windows 与 Linux 均正确
//   - 日志目录自动创建，目录不存在也不会导致启动失败

const path = require('path');
const fs = require('fs');

// 读取 .env 里的 PM2_LOG_DIR（不依赖 dotenv，避免装依赖前不可用）
(function loadLogDirFromEnvFile() {
    if (process.env.PM2_LOG_DIR) return;
    try {
        const raw = fs.readFileSync(path.join(__dirname, '.env'), 'utf8');
        for (const line of raw.split(/\r?\n/)) {
            const m = line.match(/^\s*PM2_LOG_DIR\s*=\s*(.*)\s*$/);
            if (m) {
                let v = m[1].trim().replace(/^["']|["']$/g, '');
                if (v) process.env.PM2_LOG_DIR = v;
                break;
            }
        }
    } catch (e) { /* 没有 .env 就忽略 */ }
})();

// 日志目录：默认项目内 logs/，可用 PM2_LOG_DIR 覆盖（自动创建）
const LOG_DIR = process.env.PM2_LOG_DIR
    ? path.resolve(process.env.PM2_LOG_DIR)
    : path.join(__dirname, 'logs');
try { fs.mkdirSync(LOG_DIR, { recursive: true }); } catch (e) { /* 权限不足时忽略，交给 pm2 */ }

module.exports = {
    apps: [
        {
            name: 'suixin-notes',
            // 专用入口：无条件拉起 server，依赖预检快速失败，无阻塞安装。
            // 不要改成 utils/bootstrap.js —— PM2 fork 下 require.main 判断会失效导致空转重启。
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
            error_file: path.join(LOG_DIR, 'pm2-error.log'),
            out_file: path.join(LOG_DIR, 'pm2-out.log'),
            merge_logs: true,
            log_date_format: 'YYYY-MM-DD HH:mm:ss Z'
        }
    ]
};
