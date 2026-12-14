// scripts/respawn.js
// 用途：由「管理员重启」触发，负责在旧进程退出后把服务重新拉起。
//
// 为什么单独做成脚本：
//   旧实现用 `node -e` 内联 + 固定 sleep，遇到端口未及时释放会 EADDRINUSE 直接失败，
//   且 stdio:'ignore' 导致失败无痕迹。这里改为：
//     1) 轮询端口，直到确认释放（最多 20 秒）
//     2) 再 spawn server.js，日志写入 logs/restart.log
//     3) 子进程 detached + unref，父（本脚本）退出不影响它
//
// 用法：node scripts/respawn.js [--port 35525]

const net = require('net');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const ENTRY = path.join(ROOT, 'server.js');
const LOG_DIR = path.join(ROOT, 'logs');
try { fs.mkdirSync(LOG_DIR, { recursive: true }); } catch (e) {}
const LOG_FILE = path.join(LOG_DIR, 'restart.log');

function log(msg) {
    const line = `[${new Date().toISOString()}] ${msg}\n`;
    try { fs.appendFileSync(LOG_FILE, line); } catch (e) {}
    try { process.stdout.write(line); } catch (e) {}
}

// 端口：优先命令行参数，其次环境变量，最后默认 35525
function parsePort() {
    const i = process.argv.indexOf('--port');
    if (i > -1 && process.argv[i + 1]) return parseInt(process.argv[i + 1], 10) || 35525;
    return parseInt(process.env.PORT, 10) || 35525;
}
const PORT = parsePort();

function isPortFree(port) {
    return new Promise((resolve) => {
        const srv = net.createServer();
        srv.once('error', () => resolve(false));      // EADDRINUSE
        srv.once('listening', () => srv.close(() => resolve(true)));
        try { srv.listen(port, '0.0.0.0'); } catch (e) { resolve(false); }
    });
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

(async function main() {
    log(`respawn: 等待端口 ${PORT} 释放…`);
    let free = false;
    for (let i = 0; i < 40; i++) {              // 最多 20s
        free = await isPortFree(PORT);
        if (free) break;
        await sleep(500);
    }
    if (!free) {
        log(`respawn: ❌ 端口 ${PORT} 20s 内未释放，放弃拉起（请手动 suixin restart）`);
        process.exit(1);
    }

    log(`respawn: 端口已释放，拉起 ${ENTRY}`);
    const out = fs.openSync(LOG_FILE, 'a');
    const child = spawn(process.execPath, [ENTRY], {
        cwd: ROOT,
        detached: true,
        stdio: ['ignore', out, out],
        env: process.env
    });
    child.unref();
    log(`respawn: ✅ 已拉起 PID=${child.pid}`);
    process.exit(0);
})();
