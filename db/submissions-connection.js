// db/submissions-connection.js
// 零依赖 .env 加载（dotenv 缺失时也能工作）
require('../utils/env').loadEnv();
const path = require('path');
const fs = require('fs');

const DB_PATH = process.env.SUBMISSIONS_DB_PATH
    ? path.resolve(process.env.SUBMISSIONS_DB_PATH)
    : path.join(__dirname, '../submissions.db');

console.log(`📂 投稿数据库路径: ${DB_PATH}`);

const DB_DIR = path.dirname(DB_PATH);
if (!fs.existsSync(DB_DIR)) {
    try { fs.mkdirSync(DB_DIR, { recursive: true }); } catch (e) {}
}

const Database = require('./sqlite-adapter');

let db;
try {
    db = new Database(DB_PATH);
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = NORMAL');
    db.pragma('busy_timeout = 5000');
    // 启动时合并残留 WAL，保证主库可直接复制
    try {
        const wal = require('./wal');
        wal.installAutoCheckpoint(db, { intervalMs: 3 * 60 * 1000 });
    } catch (e) {
        try { db.pragma('wal_checkpoint(TRUNCATE)'); } catch (e2) {}
    }
    console.log('✅ 投稿数据库已就绪');
} catch (e) {
    console.error('❌ 投稿数据库初始化失败:', e);
    process.exit(1);
}

db._readyPromise = Promise.resolve();
db._waitReady = () => Promise.resolve();

const _originalClose = db.close.bind(db);
let closed = false;
function closeAll() {
    if (closed) return;
    closed = true;
    try { db.pragma('wal_checkpoint(TRUNCATE)'); } catch (e) {}
    try { _originalClose(); } catch (e) {}
    console.log('💾 投稿数据库已关闭');
}
db.close = closeAll;

module.exports = db;