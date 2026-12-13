// scripts/db-snapshot.js
// 数据库快照工具（Windows / Ubuntu 通用）
//
// 背景：数据库运行在 WAL 模式，数据可能仍留在 xxx.db-wal 中。
//       只复制 xxx.db 主文件会丢失数据（甚至表结构）。
// 本工具用 SQLite 官方 backup API 生成「WAL 已合并」的自包含副本，
// 可直接复制粘贴到另一台机器使用。
//
// 用法：
//   node scripts/db-snapshot.js export [目标目录]   导出快照
//   node scripts/db-snapshot.js import <快照目录>   从快照恢复
//   node scripts/db-snapshot.js check               检查 WAL 状态

require('../utils/bootstrap');
// 零依赖加载 .env：运维脚本在 npm install 之前也要能运行
require('../utils/env').loadEnv();

const path = require('path');
const fs = require('fs');
const Database = require('../db/sqlite-adapter');

const ROOT = path.resolve(__dirname, '..');

function resolveDb(envKey, defaultName) {
    const v = process.env[envKey];
    return v ? path.resolve(ROOT, v) : path.join(ROOT, defaultName);
}

const PAIRS = [
    { name: 'notes',       db: resolveDb('NOTES_DB_PATH', 'notes.db') },
    { name: 'submissions', db: resolveDb('SUBMISSIONS_DB_PATH', 'submissions.db') }
];

/** 把源库的 WAL 合并进主文件 */
function checkpoint(dbPath) {
    if (!fs.existsSync(dbPath)) return;
    const db = new Database(dbPath);
    try { db.pragma('wal_checkpoint(TRUNCATE)'); } catch (e) {}
    db.close();
}

function pad(s, n) { return String(s) + ' '.repeat(Math.max(0, n - String(s).length)); }

function cmdCheck() {
    console.log('=== 数据库 WAL 状态 ===');
    for (const p of PAIRS) {
        if (!fs.existsSync(p.db)) { console.log(`  ${p.name}: 文件不存在 (${p.db})`); continue; }
        const wal = p.db + '-wal';
        const walSize = fs.existsSync(wal) ? fs.statSync(wal).size : 0;
        const db = new Database(p.db, { readonly: true });
        const mode = db.pragma('journal_mode', { simple: true });
        db.close();
        console.log(`  ${pad(p.name, 12)} mode=${pad(mode, 8)} wal=${walSize} bytes  ${walSize > 0 ? '⚠️ 有未合并数据' : '✓'}`);
    }
}

async function cmdExport(outDir) {
    const target = path.resolve(ROOT, outDir || 'db-snapshot');
    fs.mkdirSync(target, { recursive: true });

    console.log(`📦 导出数据库快照到: ${target}`);
    for (const p of PAIRS) {
        if (!fs.existsSync(p.db)) {
            console.log(`  ⚠️  跳过 ${p.name}: 源库不存在 ${p.db}`);
            continue;
        }
        // 先合并 WAL，保證 backup 读取到完整数据
        checkpoint(p.db);

        const src = new Database(p.db, { readonly: true });
        const destPath = path.join(target, path.basename(p.db));
        try {
            await src.backup(destPath);
            // 等待文件落盘后读取大小（部分驱动 backup 返回后写入异步完成）
            let size = 0;
            for (let i = 0; i < 20; i++) {
                try { size = fs.statSync(destPath).size; } catch (e) {}
                if (size > 0) break;
                await new Promise(r => setTimeout(r, 50));
            }
            console.log(`  ✅ ${pad(p.name, 12)} -> ${path.basename(destPath)} (${(size / 1024).toFixed(1)} KB, WAL 已合并)`);
        } finally {
            src.close();
        }
    }

    // 写一份清单，便于人工核对
    const manifest = {
        createdAt: new Date().toISOString(),
        files: PAIRS.filter(p => fs.existsSync(p.db)).map(p => path.basename(p.db))
    };
    fs.writeFileSync(path.join(target, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
    console.log(`\n✅ 快照完成。可直接复制整个目录到另一台机器的项目根目录使用。`);
    console.log(`   恢复命令: node scripts/db-snapshot.js import ${outDir || 'db-snapshot'}`);
}

function cmdImport(srcDir) {
    if (!srcDir) {
        console.error('❌ 请指定快照目录，例如: node scripts/db-snapshot.js import db-snapshot');
        process.exitCode = 1;
        return;
    }
    const source = path.resolve(ROOT, srcDir);
    if (!fs.existsSync(source)) {
        console.error(`❌ 快照目录不存在: ${source}`);
        process.exitCode = 1;
        return;
    }

    console.log(`📥 从快照恢复数据库: ${source}`);
    console.log(`   ⚠️  请先停止服务，否则可能覆盖正在写入的数据`);
    for (const p of PAIRS) {
        const file = path.join(source, path.basename(p.db));
        if (!fs.existsSync(file)) {
            console.log(`  ⚠️  跳过 ${p.name}: 快照中缺少 ${path.basename(p.db)}`);
            continue;
        }
        // 删除旧库及其 WAL/SHM，避免残留 WAL 污染恢复后的库
        for (const suffix of ['', '-wal', '-shm']) {
            const f = p.db + suffix;
            if (fs.existsSync(f)) fs.unlinkSync(f);
        }
        fs.copyFileSync(file, p.db);
        console.log(`  ✅ ${pad(p.name, 12)} <- ${path.basename(file)}`);
    }
    console.log('\n✅ 恢复完成，启动服务即可。');
}

async function main() {
    const cmd = (process.argv[2] || 'check').toLowerCase();
    if (cmd === 'export') await cmdExport(process.argv[3]);
    else if (cmd === 'import') cmdImport(process.argv[3]);
    else if (cmd === 'check') cmdCheck();
    else {
        console.log('用法:');
        console.log('  node scripts/db-snapshot.js export [目标目录]   导出快照（WAL 已合并，可直接复制）');
        console.log('  node scripts/db-snapshot.js import <快照目录>   从快照恢复');
        console.log('  node scripts/db-snapshot.js check               检查 WAL 状态');
    }
}

main().catch(e => {
    console.error('❌ 快照工具出错:', e);
    process.exitCode = 1;
});
