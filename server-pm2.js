// server-pm2.js
// PM2 专用启动入口（Windows / Ubuntu 通用）
//
// 为什么单独写这个文件：
//   bootstrap.js 依赖 `require.main === module` 判断来决定是否拉起 server，
//   但 PM2 在 fork 模式下会用 wrapper 加载脚本，导致该判断为 false —— 进程加载完就退出，
//   PM2 反复重启，表现为「卡住」。此入口无条件启动 server，彻底规避该问题。
//
// 设计要点：
//   1. 不依赖 require.main 判断，加载即启动
//   2. 不在启动时做阻塞式 npm install（避免网络差时卡死）；依赖缺失时快速失败并给出清晰提示
//   3. 统一时区与工作目录（复用 bootstrap 的副作用）
//   4. 捕获未处理异常，交给 PM2 自动重启，而不是静默退出

// 1) 时区 + 工作目录：require 一次即执行 bootstrap 的顶层副作用
require('./utils/bootstrap');

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

// 1.5) 原生模块 ABI 自适配：
// pm2 的 interpreter 是固定的 node，若与 better-sqlite3 编译版本不匹配会崩溃。
// 探测到不兼容时，用兼容的 node 重新执行本入口（exec 语义），保证迁移到任意 Node 版本的服务器都能启动。
(function ensureCompatibleNode() {
    if (process.env.__SUIXIN_NODE_REEXEC === '1') return; // 防止循环重执行
    try {
        const probe = path.join(__dirname, 'scripts', '_node-probe.js');
        const self = __filename;
        const r = spawnSync(process.execPath, [probe], { cwd: __dirname, encoding: 'utf8', timeout: 8000 });
        if (r.status === 0 && (r.stdout || '').trim() === 'OK') return; // 当前 node 可用

        const finder = path.join(__dirname, 'scripts', 'find-node.js');
        const f = spawnSync(process.execPath, [finder], { cwd: __dirname, encoding: 'utf8', timeout: 15000 });
        const compat = (f.stdout || '').trim();
        if (compat && compat !== process.execPath && fs.existsSync(compat)) {
            console.log('[pm2] 当前 Node 与原生模块不兼容，切换到:', compat);
            const child = spawnSync(compat, [self], {
                cwd: __dirname, stdio: 'inherit',
                env: Object.assign({}, process.env, { __SUIXIN_NODE_REEXEC: '1' })
            });
            process.exit(child.status == null ? 1 : child.status);
        }
    } catch (e) {
        console.error('[pm2] Node 兼容性探测异常:', e.message);
    }
})();

// 2) 依赖预检：只读检测，不阻塞安装
//    注意：不再强制检查 better-sqlite3 —— 项目优先用 Node 内置 node:sqlite，
//    better-sqlite3 只是 Node < 22.5 的可选回退。检测「适配层能否真正开库」即可。
function checkDependencies() {
    const root = path.resolve(__dirname);
    const missing = [];

    // 必装第三方依赖（dotenv 不在列：utils/env 有零依赖兜底）
    for (const name of ['express', 'express-session', 'multer']) {
        try {
            require.resolve(name, { paths: [root] });
        } catch (e) {
            missing.push(name);
        }
    }

    // SQLite 驱动：node:sqlite（内置）或 better-sqlite3（回退）任一可用即可
    try {
        const Database = require('./db/sqlite-adapter');
        const db = new Database(':memory:');
        db.close();
    } catch (e) {
        missing.push('sqlite 驱动（建议升级 Node >= 22.5，或安装 better-sqlite3）');
    }

    return missing;
}

const missing = checkDependencies();
if (missing.length) {
    console.error('[pm2] ❌ 缺少依赖: ' + missing.join(', '));
    console.error('[pm2] 请先在项目目录执行: npm install --omit=dev');
    // 以非零码退出，让 PM2 明确标记为 crash（而不是无限 waiting）
    process.exit(1);
}

// 3) 无条件拉起真正的服务
console.log('[pm2] 启动入口就绪，正在加载 server.js ...');
require('./server');

// 4) 兜底：未捕获异常打印后退出，由 PM2 autorestart 接管
process.on('uncaughtException', (err) => {
    console.error('[pm2] 未捕获异常:', err && err.stack ? err.stack : err);
    process.exit(1);
});
process.on('unhandledRejection', (reason) => {
    console.error('[pm2] 未处理的 Promise 拒绝:', reason);
});
