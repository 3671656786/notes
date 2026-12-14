// db/wal.js
// WAL 合并工具（笔记库 / 投稿库共用）
//
// 背景：SQLite 开了 WAL 后，写操作先落 -wal 文件，默认到 1000 页才自动 checkpoint。
// 表现就是 `db-snapshot check` 长期显示「⚠️ 有未合并数据 wal=148352 bytes」，
// 复制数据库时也容易漏掉数据。这里做三件事：
//   1. 把 wal_autocheckpoint 调小（256 页 ≈ 1MB），避免 WAL 长期偏大
//   2. 启动时 TRUNCATE 一次（清理上次异常退出的残留）
//   3. 运行期定时 checkpoint（先 TRUNCATE，busy 时降级 PASSIVE）
//
// 说明：TRUNCATE 需要独占访问；并发读时可能返回 busy，此时 PASSIVE 也能把已提交页
// 写回主库（只是 -wal 文件不立即截断），等下一次空闲时再 TRUNCATE。

/** 执行一次 checkpoint；truncate=true 时尝试把 -wal 截断为 0 */
function checkpoint(db, truncate = true) {
    if (!db) return { ok: false, busy: true, error: 'no-db' };
    const tryOnce = (sql) => {
        try {
            const rows = db.prepare(sql).all();
            const r = (rows && rows[0]) || {};
            return { ok: true, busy: !!Number(r.busy), log: Number(r.log) || 0, checkpointed: Number(r.checkpointed) || 0 };
        } catch (e) {
            return { ok: false, busy: true, error: e.message };
        }
    };

    if (truncate) {
        const t = tryOnce('PRAGMA wal_checkpoint(TRUNCATE)');
        if (t.ok && !t.busy) return t;
        // busy：降级 PASSIVE（不阻塞、不丢数据）
        const p = tryOnce('PRAGMA wal_checkpoint(PASSIVE)');
        return { ...p, downgraded: true };
    }
    return tryOnce('PRAGMA wal_checkpoint(PASSIVE)');
}

/** 安装运行期定时 checkpoint（unref，不阻止进程退出） */
function installAutoCheckpoint(db, options = {}) {
    const intervalMs = options.intervalMs || 5 * 60 * 1000;
    try { db.pragma('wal_autocheckpoint = 256'); } catch (e) {}
    // 启动即合并一次残留
    try { checkpoint(db, true); } catch (e) {}
    const timer = setInterval(() => {
        try { checkpoint(db, true); } catch (e) {}
    }, intervalMs);
    if (timer.unref) timer.unref();
    return timer;
}

/** 读取 -wal 文件大小（字节） */
function walSize(dbPath) {
    const p = dbPath + '-wal';
    try { return require('fs').existsSync(p) ? require('fs').statSync(p).size : 0; } catch (e) { return 0; }
}

module.exports = { checkpoint, installAutoCheckpoint, walSize };
