// scripts/control.js
// 一键运维控制中心（Windows / Ubuntu 共用，由 onekey.bat / onekey.sh 调用）
// 用法: node scripts/control.js <命令>
//
// 设计要点（全栈视角）：
//   - 不依赖 shell:true 拼接命令：Windows 下路径含空格(如 E:\Program Files)会被截断，
//     且 Node 会报 DEP0190。改为解析真实可执行文件 + 参数数组直连。
//   - pm2 只作为可选；本地默认用 server.js 前台直连（本地不需要 pm2）。

require('../utils/bootstrap');
// 零依赖加载 .env：即使还没 npm install（无 dotenv）也能读到 PORT 等配置
require('../utils/env').loadEnv();

const path = require('path');
const fs = require('fs');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
// 版本号：单一来源 package.json
let VERSION = 'unknown';
try { VERSION = require('../package.json').version || 'unknown'; } catch (e) {}
const PORT = parseInt(process.env.PORT) || 35525;
const SUBMIT_PORT = parseInt(process.env.SUBMIT_PORT) || 35530; // 投稿站端口（与主站同进程）
const PORTS = [PORT, SUBMIT_PORT];
const IS_WIN = process.platform === 'win32';

/**
 * 关键：原生模块(better-sqlite3)按 Node ABI 编译，机器上有多个 Node 时，
 * 当前 node 可能不兼容（NODE_MODULE_VERSION 不匹配导致启动崩溃）。
 * 启动时探测出真正能加载原生模块的 node，后续所有子进程都用它。
 * 这同时保障迁移到任意 Node 版本的服务器后仍自动可用。
 */
const COMPAT_NODE = (function () {
    try {
        const r = spawnSync(process.execPath, [path.join(__dirname, 'find-node.js')], {
            cwd: ROOT, encoding: 'utf8', timeout: 15000
        });
        const p = (r.stdout || '').trim();
        return p && fs.existsSync(p) ? p : process.execPath;
    } catch (e) {
        return process.execPath;
    }
})();

/* ---------- 安全命令执行：解析可执行文件，绝不用 shell 拼接 ---------- */
function resolveBin(cmd) {
    // 在 PATH 中查找真实可执行文件，避免 Windows 下 shell 拼接导致的空格路径截断
    const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
    const names = IS_WIN
        ? [cmd, ...(process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD')
            .split(';').filter(Boolean).map(e => cmd + e)]
        : [cmd];
    for (const dir of dirs) {
        for (const name of names) {
            const p = path.join(dir, name);
            try {
                if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
            } catch (e) {}
        }
    }
    return cmd; // 找不到就交给 spawn 按 PATH 解析
}

function run(cmd, args, opts) {
    opts = opts || {};
    const bin = resolveBin(cmd) || cmd;
    const spawnOpts = Object.assign({ cwd: opts.cwd || ROOT }, opts);
    delete spawnOpts.capture;
    if (opts.stdio === undefined) spawnOpts.stdio = opts.capture ? 'pipe' : 'inherit';
    return spawnSync(bin, args || [], spawnOpts);
}

function runCapture(cmd, args) { return run(cmd, args, { capture: true, encoding: 'utf8' }); }

/* ---------- 工具函数 ---------- */

function formatBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(2) + ' MB';
    return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
}

/** 读取流量统计（只读打开数据库，不影响正在运行的服务） */
function readTrafficStats() {
    let db = null;
    try {
        const Database = require('../db/sqlite-adapter');
        const dbPath = process.env.NOTES_DB_PATH || path.join(ROOT, 'notes.db');
        db = new Database(dbPath, { readonly: true, fileMustExist: true });
        const row = db.prepare(`SELECT
                COALESCE(SUM(total_bytes),0)    AS total,
                COALESCE(SUM(download_bytes),0) AS download,
                COALESCE(SUM(preview_bytes),0)  AS preview,
                COALESCE(SUM(visit_count),0)    AS visits,
                COUNT(*)                        AS ips
            FROM ip_stats`).get();
        let today = 0;
        try {
            const r2 = db.prepare(`SELECT COALESCE(SUM(v.cnt),0) AS c FROM (SELECT COUNT(*) AS cnt FROM visit_log WHERE date(visited_at) = date('now','localtime')) v`).get();
            today = (r2 && r2.c) || 0;
        } catch (e) {}
        return {
            total: row.total || 0,
            download: row.download || 0,
            preview: row.preview || 0,
            visits: row.visits || 0,
            ips: row.ips || 0,
            todayVisits: today
        };
    } catch (e) {
        return null;
    } finally {
        if (db) { try { db.close(); } catch (e) {} }
    }
}

function pm2Available() {
    return runCapture('pm2', ['--version']).status === 0;
}
function pm2HasApp() {
    const r = runCapture('pm2', ['list']);
    return r.status === 0 && /suixin-notes/.test(r.stdout || '');
}

/** 读取 pm2 中本应用的状态（name/status/pid/restarts），未托管返回 null */
function pm2AppInfo() {
    const r = runCapture('pm2', ['jlist']);
    if (r.status !== 0) return null;
    try {
        const list = JSON.parse(r.stdout || '[]');
        const app = list.find(a => a && a.name === 'suixin-notes');
        if (!app || !app.pm2_env) return null;
        return {
            status: app.pm2_env.status,
            pid: app.pid,
            restarts: app.pm2_env.restart_time,
            uptime: app.pm2_env.pm_uptime
        };
    } catch (e) {
        return null;
    }
}

function printHelp() {
    console.log('');
    console.log(`随心云笔记 一键运维脚本  v${VERSION}`);
    console.log(`站点: 主站 ${PORT}  |  投稿站 ${SUBMIT_PORT}`);
    console.log('');
    console.log('用法: node scripts/control.js <命令>');
    console.log('');
    console.log('  start        启动服务（本地用 node 直连，自动检查依赖）');
    console.log('  start-pm2    用 PM2 启动（服务器部署用）');
    console.log('  stop         停止服务');
    console.log('  restart      重启服务');
    console.log('  status       查看服务状态');
    console.log('  version      查看版本号');
    console.log('  deps         检查/安装依赖');
    console.log('  backup       导出数据库快照（可直接复制到另一台机器）');
    console.log('  restore      从数据库快照恢复');
    console.log('  maint-on     开启维护模式');
    console.log('  maint-off    关闭维护模式');
    console.log('');
}

/** 检查某个端口是否在监听，返回 PID 或 null */
function pidOnPort(port) {
    if (IS_WIN) {
        const r = runCapture('netstat', ['-ano']);
        const line = (r.stdout || '').split('\n').find(l => l.includes(':' + port) && /LISTENING/i.test(l));
        return line ? line.trim().split(/\s+/).pop() : null;
    }
    const r = runCapture('sh', ['-c', `lsof -ti tcp:${port} 2>/dev/null || ss -ltnp 2>/dev/null | grep ':${port}'`]);
    const pid = (r.stdout || '').trim().split('\n')[0];
    return pid && /^\d+$/.test(pid) ? pid : null;
}

function findPids() {
    if (pm2HasApp()) return { via: 'pm2', found: true };
    // 主站与投稿站同进程，任一端口在监听即视为运行中
    for (const p of PORTS) {
        const pid = pidOnPort(p);
        if (pid) return { via: 'pid', pid };
    }
    return { via: 'none', found: false };
}

function cmdStatus() {
    console.log(`随心云笔记 v${VERSION}`);
    const app = pm2AppInfo();
    if (app) {
        const up = app.status === 'online';
        console.log(`${up ? '✅' : '⛔'} pm2 托管中：suixin-notes [${app.status}]` +
            (app.pid ? ` PID ${app.pid}` : '') + ` 重启 ${app.restarts || 0} 次`);
    }
    let allUp = true;
    for (const p of PORTS) {
        const pid = pidOnPort(p);
        const label = p === PORT ? '主站' : '投稿站';
        if (pid) console.log(`✅ ${label}运行中（端口 ${p}，PID ${pid}）`);
        else { console.log(`⛔ ${label}未运行（端口 ${p} 无监听）`); allUp = false; }
    }
    // 流量统计（累计 + 今日访问）
    const tr = readTrafficStats();
    if (tr) {
        console.log(`📊 流量：总计 ${formatBytes(tr.total)}（附件下载 ${formatBytes(tr.download)}）  ` +
            `访问 ${tr.visits} 次 · ${tr.ips} 个 IP · 今日 ${tr.todayVisits} 次`);
    } else {
        console.log('📊 流量：暂无数据（数据库未就绪或尚未统计）');
    }

    if (!pm2HasApp() && allUp) return;
    if (!pm2HasApp() && !allUp) {
        const info = findPids();
        if (!info.pid) console.log('ℹ️  整体服务未运行');
    }
}

function cmdStop() {
    if (pm2Available() && pm2HasApp()) {
        const r = run('pm2', ['stop', 'suixin-notes']);
        if (r.status === 0) { console.log('✅ 已通过 pm2 停止服务'); return; }
    }
    const info = findPids();
    if (info.pid) {
        const killer = IS_WIN
            ? run('taskkill', ['/PID', info.pid, '/F'])
            : run('kill', [info.pid]);
        console.log(killer.status === 0 ? '✅ 服务已停止' : '⚠️  停止失败，请手动处理');
    } else {
        console.log('ℹ️  服务未运行，无需停止');
    }
}

function cmdDeps(cb) {
    // 用「兼容的 node」执行依赖检查：ensureDependencies 的 ABI 校验/rebuild
    // 必须基于真正会运行 server 的那个 node，否则会误判并徒劳重建。
    const runner = path.join(__dirname, '_deps-runner.js');
    const r = spawnSync(COMPAT_NODE, [runner], { cwd: ROOT, stdio: 'inherit', env: process.env });
    const ok = r.status === 0;
    if (cb) cb(ok);
    return ok;
}

function runScript(script, args, cb) {
    const r = spawnSync(COMPAT_NODE, [path.join(ROOT, script), ...(args || [])], {
        cwd: ROOT, stdio: 'inherit', env: process.env
    });
    if (cb) cb(r.status === 0);
    return r.status === 0;
}

/* ---------- 启动：本地直连 / pm2 两条明确路径 ---------- */
function startForeground() {
    console.log(`🚀 前台启动服务，主站 ${PORT} + 投稿站 ${SUBMIT_PORT} ...`);
    if (COMPAT_NODE !== process.execPath) {
        console.log(`ℹ️  当前 Node 与原生模块不兼容，自动改用: ${COMPAT_NODE}`);
    }
    const child = spawn(COMPAT_NODE, [path.join(ROOT, 'server.js')], {
        cwd: ROOT, stdio: 'inherit', env: process.env
    });
    child.on('exit', code => { process.exitCode = code || 0; });
}

function startPm2() {
    if (!pm2Available()) { console.warn('⚠️  未检测到 pm2，请先 npm i -g pm2'); return false; }
    const r = run('pm2', ['start', path.join(ROOT, 'ecosystem.config.js')]);
    if (r.status !== 0) { console.warn('⚠️  pm2 启动失败'); return false; }
    console.log(`✅ pm2 已启动，访问 http://localhost:${PORT}`);
    return true;
}

function cmdStart(usePm2) {
    cmdDeps((ok) => {
        if (!ok) { process.exitCode = 1; return; }
        // 即使没显式要求 pm2，只要该应用已被 pm2 托管（含 stopped），就走 pm2，
        // 避免「前台进程 + pm2 进程」双开抢端口
        if (usePm2 || (pm2Available() && pm2HasApp())) { startPm2(); return; }
        startForeground();
    });
}

/** 通过 pm2 重启（识别 pm2 托管的进程） */
function cmdRestart() {
    if (pm2Available() && pm2HasApp()) {
        const r = run('pm2', ['restart', 'suixin-notes']);
        if (r.status === 0) {
            console.log('✅ 已通过 pm2 重启服务');
            run('pm2', ['save'], { capture: true }); // 同步进程列表，保证开机自启
            return;
        }
        console.warn('⚠️  pm2 重启失败，回退为手动重启');
    }
    cmdStop();
    setTimeout(() => cmdStart(false), 800);
}

function main() {
    const cmd = (process.argv[2] || 'help').toLowerCase();
    switch (cmd) {
        case 'start': cmdStart(false); break;
        case 'start-pm2': cmdStart(true); break;
        case 'stop': cmdStop(); break;
        case 'restart': cmdRestart(); break;
        case 'status': cmdStatus(); break;
        case 'version':
        case '-v':
        case '--version':
            console.log(`随心云笔记 v${VERSION}`); break;
        case 'deps': cmdDeps(); break;
        case 'repair-config':
        case 'fix-config':
            runScript('scripts/repair-config.js', process.argv.slice(3)); break;
        case 'turnstile-check':
        case 'ts-check':
            runScript('scripts/turnstile-check.js', []); break;
        case 'backup': runScript('scripts/db-snapshot.js', ['export']); break;
        case 'restore': runScript('scripts/db-snapshot.js', ['import', process.argv[3] || 'db-snapshot']); break;
        case 'maint-on': runScript('maintenance.js', ['on', ...process.argv.slice(3)]); break;
        case 'maint-off': runScript('maintenance.js', ['off']); break;
        case 'help':
        default: printHelp(); break;
    }
}

main();
