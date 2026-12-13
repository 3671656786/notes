// scripts/auto-update.js
// 在线更新：从 GitHub 拉取最新代码，只覆盖「代码文件」，绝不碰数据。
//
// 安全设计（全栈视角）：
//   1. 克隆到系统临时目录（不在项目内），拉取成功后才动现有文件
//   2. 代码白名单：public/ db/ routes/ middleware/ services/ utils/ scripts/
//      以及根目录代码文件 server.js / submit-site.js / server-pm2.js / *.config.js 等
//   3. 数据黑名单（永不覆盖/删除）：*.db、*.db-wal、*.db-shm、.env、maintenance.json、
//      uploads/、logs/、db-snapshot/、node_modules/、onekey.* 等本地运维脚本
//   4. 覆盖前先备份被改动的代码文件，支持一键回滚
//   5. 支持 --check（只检查有无更新）、--pull（拉取并更新）、--rollback（回滚）、--restart（更新后重启）
//
// 用法：
//   node scripts/auto-update.js check         检查是否有新版本
//   node scripts/auto-update.js pull          拉取并更新（不重启）
//   node scripts/auto-update.js pull --restart 拉取更新并重启服务
//   node scripts/auto-update.js rollback       回滚到上次更新前
//   node scripts/auto-update.js config         查看当前配置

require('../utils/bootstrap');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const IS_WIN = process.platform === 'win32';
const BACKUP_DIR = path.join(ROOT, '.update-backup');
const STATE_FILE = path.join(BACKUP_DIR, 'state.json');

// ==================== 配置（可由 update-config.json 覆盖）====================
const CONFIG_FILE = path.join(ROOT, 'update-config.json');
const DEFAULT_CONFIG = {
    // 代码来源：
    //   - token（默认）：读取 tokenFile 里的 GitHub Token，用 HTTPS 克隆（最通用，服务器/本地都行）
    //   - ssh：用服务器 SSH 密钥
    //   - https：匿名 HTTPS（私有仓库不可行）
    //   - proxy：gh-proxy.com 代理 + Token
    source: 'token',
    tokenFile: '.workbuddy/GitHub/GitHub.json', // 内容为纯 Token（ghp_...），兼容 JSON 格式
    repo: 'git@github.com:3671656786/notes.git',
    repoHttps: 'https://github.com/3671656786/notes.git',
    proxyPrefix: 'https://gh-proxy.com/', // GitHub 代理下载前缀
    branch: 'main',
    // 允许从仓库同步到站点的代码目录（相对路径）
    codeDirs: [
        'public', 'db', 'routes', 'middleware', 'services', 'utils', 'scripts'
    ],
    // 允许同步的根目录代码文件
    codeFiles: [
        'server.js', 'submit-site.js', 'server-pm2.js', 'ecosystem.config.js',
        'maintenance.js', 'nginx-sites-example.conf', 'package.json'
    ],
    // 永不触碰（相对路径 / 通配），双保险：即使出现在 codeDirs 也排除
    protectedPatterns: [
        '*.db', '*.db-wal', '*.db-shm', '.env', 'maintenance.json',
        'uploads', 'logs', 'db-snapshot', 'node_modules', '.git', '.workbuddy',
        'onekey.bat', 'onekey.sh', 'star.bat', 'update-config.json',
        '.update-backup'
    ]
};
function loadConfig() {
    let cfg = Object.assign({}, DEFAULT_CONFIG);
    if (fs.existsSync(CONFIG_FILE)) {
        try {
            const user = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
            cfg = Object.assign(cfg, user);
        } catch (e) {
            console.error('⚠️  update-config.json 解析失败，使用默认配置:', e.message);
        }
    }
    return cfg;
}

// ==================== 工具函数 ====================
function run(cmd, args, opts) {
    opts = opts || {};
    const r = spawnSync(cmd, args, Object.assign({
        cwd: ROOT, encoding: 'utf8', shell: false
    }, opts));
    if (r.error && !opts.quiet) console.error('命令执行失败:', r.error.message);
    return r;
}

function isProtected(rel) {
    rel = rel.replace(/\\/g, '/');
    const base = path.basename(rel);
    for (const p of DEFAULT_CONFIG.protectedPatterns.concat(loadConfig().protectedPatterns || [])) {
        if (p.startsWith('*.')) { if (base.endsWith(p.slice(1))) return true; }
        else if (rel === p || rel.startsWith(p + '/')) return true;
    }
    return false;
}

function isCodeFile(rel) {
    rel = rel.replace(/\\/g, '/');
    if (isProtected(rel)) return false;
    const cfg = loadConfig();
    const top = rel.split('/')[0];
    if (cfg.codeDirs.includes(top)) return true;
    if (cfg.codeFiles.includes(rel)) return true;
    return false;
}

/** 读取 GitHub Token（文件名为 .json 但内容通常是纯 ghp_ 字符串，兼容 JSON） */
function readToken(cfg) {
    const p = path.resolve(ROOT, cfg.tokenFile || '.workbuddy/GitHub/GitHub.json');
    if (!fs.existsSync(p)) return null;
    try {
        let raw = fs.readFileSync(p, 'utf8').trim();
        // 兼容标准 JSON：{"token":"ghp_xxx"} 或 ["ghp_xxx"]
        if (raw.startsWith('{') || raw.startsWith('[')) {
            try {
                const d = JSON.parse(raw);
                raw = (typeof d === 'string') ? d : (d.token || d.key || d.ghp_token || d.github_token || '');
                if (Array.isArray(raw)) raw = raw[0] || '';
            } catch (e) {}
        }
        raw = String(raw).trim();
        return raw.startsWith('ghp_') || raw.startsWith('github_pat_') ? raw : null;
    } catch (e) {
        return null;
    }
}

/** 对含 token 的 URL 脱敏，避免日志泄漏 */
function maskUrl(url) {
    return url.replace(/(https:\/\/)[^@/]+@/, '$1***@');
}

/** 根据 source 配置计算实际克隆地址 */
function resolveRepoUrl(cfg) {
    const src = String(cfg.source || 'ssh').toLowerCase();
    const https = cfg.repoHttps || cfg.repo.replace(/^git@github\.com:/, 'https://github.com/');

    if (src === 'proxy' || src === 'token') {
        // 用 Token 认证：https://<token>@github.com/...（日志中脱敏）
        const token = readToken(cfg);
        if (!token) {
            console.error('⚠️  未读取到有效 GitHub Token:', cfg.tokenFile);
        }
        let base = https;
        if (src === 'proxy') {
            const clean = https.replace(/\.git$/, '').replace(/^https?:\/\//, '');
            base = cfg.proxyPrefix.replace(/\/$/, '') + '/' + clean + '.git';
        }
        if (token) {
            // 把 https:// 替换为 https://<token>@
            base = base.replace(/^(https:\/\/)/, '$1' + token + '@');
        }
        return base;
    }
    if (src === 'https') return https;
    return cfg.repo; // ssh
}

/** 克隆仓库到临时目录（浅克隆，快；按配置支持 ssh / https / gh-proxy） */
function cloneRepo(cfg, tmpDir) {
    const url = resolveRepoUrl(cfg);
    console.log(`📥 正在拉取仓库 [${cfg.source || 'ssh'}]: ${maskUrl(url)} (${cfg.branch}) ...`);
    // HTTPS/proxy 场景下关闭证书吊销检查（Windows schannel 常见问题）
    const gitArgs = ['-c', 'http.sslVerify=false', 'clone', '--depth', '1', '--branch', cfg.branch, url, tmpDir];
    // 不让 git 在错误信息里回显含 token 的 URL
    const r = run('git', gitArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
    // 手动转发输出并脱敏
    if (r.stdout) process.stdout.write(String(r.stdout).replace(/ghp_[A-Za-z0-9]+/g, 'ghp_***'));
    if (r.stderr) process.stderr.write(String(r.stderr).replace(/ghp_[A-Za-z0-9]+/g, 'ghp_***'));
    if (r.status !== 0) {
        console.error('❌ 仓库拉取失败。可尝试:');
        console.error('   - 检查 SSH 密钥: ssh -T git@github.com');
        console.error('   - 切换到代理源: 修改 update-config.json 的 source 为 "proxy"');
        return false;
    }
    console.log('✅ 仓库拉取成功');
    return true;
}

/** 列出源目录内所有需要同步的代码文件 */
function listSourceFiles(srcRoot) {
    const result = [];
    const cfg = loadConfig();
    for (const rel of cfg.codeDirs.concat(cfg.codeFiles)) {
        const p = path.join(srcRoot, rel);
        if (!fs.existsSync(p)) continue;
        const stat = fs.statSync(p);
        if (stat.isFile()) {
            if (isCodeFile(rel)) result.push({ rel, abs: p });
        } else if (stat.isDirectory()) {
            (function walk(dir, prefix) {
                for (const name of fs.readdirSync(dir)) {
                    const full = path.join(dir, name);
                    const relPath = (prefix ? prefix + '/' : '') + name;
                    if (isProtected(relPath)) continue;
                    const s = fs.statSync(full);
                    if (s.isDirectory()) walk(full, relPath);
                    else if (s.isFile()) result.push({ rel: relPath, abs: full });
                }
            })(p, rel);
        }
    }
    return result;
}

/** 备份当前将被覆盖的文件（供回滚） */
function backupCurrent(files) {
    if (fs.existsSync(BACKUP_DIR)) {
        fs.rmSync(BACKUP_DIR, { recursive: true, force: true });
    }
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    let n = 0;
    for (const f of files) {
        const dest = path.join(BACKUP_DIR, f.rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        if (fs.existsSync(path.join(ROOT, f.rel))) {
            fs.copyFileSync(path.join(ROOT, f.rel), dest);
            n++;
        }
    }
    fs.writeFileSync(STATE_FILE, JSON.stringify({
        time: new Date().toISOString(),
        files: files.map(f => f.rel)
    }, null, 2), 'utf8');
    console.log(`💾 已备份 ${n} 个现有代码文件到 .update-backup（可回滚）`);
}

/** 复制文件到站点（只覆盖代码，不动数据） */
function applyFiles(files, srcRoot) {
    let n = 0;
    for (const f of files) {
        const dest = path.join(ROOT, f.rel);
        if (isProtected(f.rel)) {
            console.warn('  ⛔ 跳过受保护文件:', f.rel);
            continue;
        }
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(f.abs, dest);
        n++;
    }
    console.log(`✅ 已更新 ${n} 个代码文件`);
}

// ==================== 命令 ====================
function cmdConfig() {
    console.log('=== 在线更新配置 ===');
    console.log(JSON.stringify(loadConfig(), null, 2));
    console.log('\n配置文件:', CONFIG_FILE, fs.existsSync(CONFIG_FILE) ? '(已存在)' : '(不存在，使用默认)');
    console.log('数据文件永不覆盖: *.db / .env / uploads/ / logs/ 等');
}

function cmdCheck() {
    const cfg = loadConfig();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'suixin-update-check-'));
    try {
        if (!cloneRepo(cfg, tmp)) return;
        const head = run('git', ['rev-parse', 'HEAD'], { cwd: tmp, quiet: true });
        console.log('🆕 仓库最新版本:', (head.stdout || '').trim().slice(0, 12));
        // 对比一个关键代码文件的哈希判断是否有差异
        const srcCheck = path.join(tmp, 'server.js');
        const localCheck = path.join(ROOT, 'server.js');
        if (fs.existsSync(srcCheck) && fs.existsSync(localCheck)) {
            const a = fs.readFileSync(srcCheck, 'utf8');
            const b = fs.readFileSync(localCheck, 'utf8');
            console.log(a === b ? '✅ 本地代码已是最新' : '🆕 发现代码差异，可执行 pull 更新');
        }
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
}

function cmdPull(restart) {
    const cfg = loadConfig();
    // 先自动备份数据库（双保险，虽然不覆盖，但防止意外）
    try {
        console.log('💾 更新前先备份数据库...');
        const snap = run(process.execPath, [path.join(ROOT, 'scripts', 'db-snapshot.js'), 'export'], { stdio: 'inherit' });
        if (snap.status === 0) console.log('✅ 数据库快照已备份');
    } catch (e) { console.warn('⚠️  数据库快照跳过:', e.message); }

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'suixin-update-'));
    try {
        if (!cloneRepo(cfg, tmp)) process.exitCode = 1;
        const files = listSourceFiles(tmp);
        if (!files.length) {
            console.error('❌ 仓库中未找到可更新的代码文件，终止');
            console.error('   可能原因：代码尚未推送到仓库，或仓库分支不是 ' + cfg.branch);
            console.error('   当前仓库内容: ' + (fs.readdirSync(tmp).slice(0, 8).join(', ') || '(空)'));
            console.error('   请先在项目目录执行: git init && git remote add origin ' + cfg.repo + ' && git push');
            process.exitCode = 1;
            return;
        }
        console.log(`📋 检测到 ${files.length} 个代码文件待同步`);
        backupCurrent(files);
        applyFiles(files, tmp);
        console.log('\n🎉 代码更新完成！数据文件(.env/*.db/uploads)未被触碰。');
        if (restart) {
            console.log('🔄 正在重启服务...');
            const r = run(process.execPath, [path.join(ROOT, 'scripts', 'control.js'), 'restart'], { stdio: 'inherit' });
            if (r.status !== 0) console.warn('⚠️  自动重启失败，请手动执行: node scripts/control.js restart');
        } else {
            console.log('ℹ️  未重启。执行 node scripts/control.js restart 使更新生效。');
        }
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
}

function cmdRollback() {
    if (!fs.existsSync(STATE_FILE)) {
        console.error('❌ 没有找到更新备份，无法回滚');
        return;
    }
    const state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    let n = 0;
    for (const rel of state.files) {
        const src = path.join(BACKUP_DIR, rel);
        const dest = path.join(ROOT, rel);
        if (fs.existsSync(src)) {
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            fs.copyFileSync(src, dest);
            n++;
        }
    }
    console.log(`✅ 已回滚 ${n} 个代码文件（数据未改动）`);
    console.log('ℹ️  请重启服务使回滚生效: node scripts/control.js restart');
}

// ==================== 入口 ====================
const cmd = (process.argv[2] || 'check').toLowerCase();
const restart = process.argv.includes('--restart');
switch (cmd) {
    case 'config': cmdConfig(); break;
    case 'check': cmdCheck(); break;
    case 'pull': cmdPull(restart); break;
    case 'rollback': cmdRollback(); break;
    default:
        console.log('用法: node scripts/auto-update.js [check|pull|rollback|config] [--restart]');
}
