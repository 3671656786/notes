// utils/bootstrap.js
// 跨平台启动引导（Windows / Ubuntu 通用）
// 1. 固定时区：所有入口（含独立脚本、pm2）统一 Asia/Shanghai
// 2. 固定工作目录：.env 里的 notes.db / uploads/* 等相对路径统一基于项目根目录解析，
//    避免从不同目录启动（例如 pm2、计划任务、双击脚本）时找不到数据库
//
// 用法：
//   - 作为模块：require('./utils/bootstrap')  （server.js / 维护脚本顶部引入）
//   - 作为入口：node utils/bootstrap.js       （自动补装依赖后拉起 server.js）

const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

// 时区必须在任何 Date 操作之前设置
process.env.TZ = 'Asia/Shanghai';

// 统一工作目录，使 dotenv 和所有相对路径都指向项目根
if (process.cwd() !== ROOT) {
    try { process.chdir(ROOT); } catch (e) {
        console.warn('⚠️  切换工作目录失败:', e.message);
    }
}

/**
 * 解析 npm 路径：优先用「与当前 node 同目录」的 npm。
 * 关键：npm rebuild 必须用运行 server 的那个 node，否则 ABI 还是对不上。
 * Windows 的 npm.cmd 内部固定调用同目录 node.exe，所以必须匹配。
 * 直接执行不用 shell，避免空格路径截断与 DEP0190。
 */
function resolveNpm() {
    const nodeDir = path.dirname(process.execPath);
    const name = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const same = path.join(nodeDir, name);
    try { if (fs.existsSync(same)) return same; } catch (e) {}

    const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
    for (const d of dirs) {
        const p = path.join(d, name);
        try { if (fs.existsSync(p) && fs.statSync(p).isFile()) return p; } catch (e) {}
    }
    return name;
}

/**
 * SQLite 驱动是否真正可用。
 * 统一走 db/sqlite-adapter（优先 Node 内置 node:sqlite，无原生模块、无 ABI 问题；
 * 老 Node 才回退 better-sqlite3）。不再直接检测 better-sqlite3 本身。
 */
function sqliteLoadable() {
    try {
        const Database = require('../db/sqlite-adapter');
        const db = new Database(':memory:');
        db.close();
        return true;
    } catch (e) {
        return { ok: false, msg: String(e && e.message || '') };
    }
}

/**
 * 执行一次 npm 命令。
 * Windows 下 npm.cmd 是批处理，必须用 cmd.exe /c 调用（直接 spawn 会 EINVAL）；
 * 关键：整条命令用引号包住，避免 E:\Program Files 这类空格路径被截断。
 * Unix 下直接 spawn npm 即可。
 */
function runNpm(args) {
    if (process.platform === 'win32') {
        const npmPath = resolveNpm();
        // cmd /c ""C:\path with space\npm.cmd" rebuild better-sqlite3"
        const cmdline = ['"' + npmPath + '"', ...args.map(a => '"' + a + '"')].join(' ');
        return spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', '"' + cmdline + '"'], {
            cwd: ROOT, stdio: 'inherit'
        });
    }
    return spawnSync(resolveNpm(), args, { cwd: ROOT, stdio: 'inherit' });
}

/**
 * 检查依赖：基于 SQLite 适配层验证可用性。
 *   - Node >= 22.5：内置 node:sqlite 直接可用，零依赖、无需安装、绝无 ABI 问题
 *   - 老 Node：适配层回退 better-sqlite3，若缺失则自动 npm install
 * 不再做 rebuild better-sqlite3（那正是 ABI 报错的来源）。
 */
function ensureDependencies() {
    const result = sqliteLoadable();
    if (result === true) return true;

    // 适配层不可用：老 Node 且 better-sqlite3 缺失/损坏，尝试安装
    console.log('📦 SQLite 驱动不可用，正在安装依赖（npm install --omit=dev）...');
    console.log('   当前 Node:', process.version);
    const r = runNpm(['install', '--omit=dev']);
    if (r.status !== 0) {
        console.error('❌ 依赖安装失败，请手动执行: cd 项目目录 && npm install');
        return false;
    }
    const retry = sqliteLoadable();
    if (retry === true) { console.log('✅ 依赖安装完成'); return true; }
    console.error('❌ SQLite 驱动仍不可用:', retry.msg || '');
    console.error('   建议升级到 Node >= 22.5（内置 SQLite，无需原生模块）');
    return false;
}

module.exports = { ROOT, ensureDependencies };

/**
 * 判断是否应由本文件拉起 server：
 * - 直接 `node utils/bootstrap.js`：require.main === module
 * - PM2 等 wrapper 以参数形式加载本文件：process.argv[1] 指向本文件
 * 两种情况下都应启动；被 server.js 作为模块 require 时则不应重复启动。
 */
function isEntryPoint() {
    if (require.main === module) return true;
    const argv1 = process.argv[1] ? path.resolve(process.argv[1]) : '';
    return argv1 === __filename;
}

// 自动脚本入口：先补依赖，再启动服务
if (isEntryPoint()) {
    if (!ensureDependencies()) process.exit(1);
    require('../server');
}
