// db/connection.js
// 零依赖 .env 加载（dotenv 缺失时也能工作，保证运维脚本在装依赖前可用）
require('../utils/env').loadEnv();
const path = require('path');
const fs = require('fs');

const DB_PATH = process.env.NOTES_DB_PATH
    ? path.resolve(process.env.NOTES_DB_PATH)
    : path.join(__dirname, '../notes.db');

console.log(`📂 数据库路径: ${DB_PATH}`);

// 确保目录存在
const DB_DIR = path.dirname(DB_PATH);
if (!fs.existsSync(DB_DIR)) {
    try { fs.mkdirSync(DB_DIR, { recursive: true }); } catch (e) {}
}

// ====== 加载 SQLite 驱动（内置 node:sqlite 优先，无 ABI 问题）======
const Database = require('./sqlite-adapter');

// ====== 打开数据库 ======
let db;
try {
    db = new Database(DB_PATH);
    // WAL 模式：better-sqlite3 原生支持，能显著提升性能
    try { db.pragma('journal_mode = WAL'); } catch (e) {}
    try { db.pragma('synchronous = NORMAL'); } catch (e) {}
    try { db.pragma('foreign_keys = ON'); } catch (e) {}
    try { db.pragma('busy_timeout = 5000'); } catch (e) {}
    // 启动时合并残留 WAL，并安装运行期自动 checkpoint（小阈值 + 定时 TRUNCATE）
    try {
        const wal = require('./wal');
        wal.installAutoCheckpoint(db, { intervalMs: 3 * 60 * 1000 });
    } catch (e) {
        // 兜底：老逻辑
        try { db.pragma('wal_checkpoint(TRUNCATE)'); } catch (e2) {}
    }
    console.log(`✅ 笔记数据库已就绪 (${Database.backend} + WAL)`);
} catch (e) {
    console.error('❌ 数据库初始化失败:', e);
    process.exit(1);
}

// ====== 兼容原有 async 初始化接口 ======
db._readyPromise = Promise.resolve();
db._waitReady = () => Promise.resolve();

// ====== 关闭处理 ======
const _originalClose = db.close.bind(db);
let closed = false;
function closeAll() {
    if (closed) return;
    closed = true;
    try {
        // 关闭前合并 WAL 到主文件，避免遗留 -wal/-shm
        db.pragma('wal_checkpoint(TRUNCATE)');
    } catch (e) {}
    try { _originalClose(); } catch (e) {}
    console.log('💾 数据库已关闭');
}
db.close = closeAll;

// ====== 信号处理 ======
process.on('SIGINT',  () => { console.log('\n🛑 收到 SIGINT');  closeAll(); process.exit(0); });
process.on('SIGTERM', () => { console.log('\n🛑 收到 SIGTERM'); closeAll(); process.exit(0); });
process.on('exit',    () => { try { closeAll(); } catch (e) {} });
process.on('uncaughtException', (err) => {
    console.error('❌ 未捕获异常:', err);
    try { closeAll(); } catch (e) {}
    process.exit(1);
});

module.exports = db;