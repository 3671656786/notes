// db/init.js
const db = require('./connection');

async function initDatabase() {
    await db._waitReady();

    // ===== 1. 基础表（CREATE TABLE IF NOT EXISTS） =====
    // 注意：不能在这里写 `CREATE INDEX ... ON notes(pinned_at)`，
    // 因为旧库的 notes 表存在时，CREATE TABLE 被跳过，字段不会被添加，
    // 会导致后面的 CREATE INDEX 报 "no such column: pinned_at"
    db.exec(`
        CREATE TABLE IF NOT EXISTS notes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT,
            content TEXT,
            createdAt DATETIME DEFAULT (datetime('now')),
            updatedAt DATETIME DEFAULT (datetime('now')),
            createdBy INTEGER,
            folderId INTEGER DEFAULT 0,
            pinned_at DATETIME DEFAULT NULL
        );

        CREATE TABLE IF NOT EXISTS note_attachments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            noteId INTEGER NOT NULL,
            fileUrl TEXT NOT NULL,
            fileName TEXT NOT NULL,
            fileType TEXT,
            fileSize INTEGER,
            createdAt DATETIME DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS note_folders (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            parentId INTEGER DEFAULT 0,
            createdBy INTEGER NOT NULL,
            createdAt DATETIME DEFAULT (datetime('now')),
            updatedAt DATETIME DEFAULT (datetime('now'))
        );

        CREATE INDEX IF NOT EXISTS idx_notes_folderId ON notes(folderId);
        CREATE INDEX IF NOT EXISTS idx_notes_updatedAt ON notes(updatedAt);
        CREATE INDEX IF NOT EXISTS idx_note_folders_parent ON note_folders(parentId);
        CREATE INDEX IF NOT EXISTS idx_note_attachments_noteId ON note_attachments(noteId);
    `);

    // ===== 2. 兼容旧库：为 notes 添加 pinned_at 字段（若缺失） =====
    try {
        const cols = db.prepare('PRAGMA table_info(notes)').all();
        const colNames = cols.map(c => c.name);

        if (!colNames.includes('pinned_at')) {
            console.log('🔧 检测到旧库缺少 pinned_at 字段，正在添加...');
            db.exec('ALTER TABLE notes ADD COLUMN pinned_at DATETIME DEFAULT NULL');
            console.log('✅ pinned_at 字段已添加');
        }
    } catch (e) {
        console.error('⚠️  检查/添加 pinned_at 字段失败:', e.message);
    }

    // ===== 3. 为 pinned_at 建索引（ALTER 之后执行） =====
    try {
        db.exec('CREATE INDEX IF NOT EXISTS idx_notes_pinned ON notes(pinned_at)');
    } catch (e) {
        console.error('⚠️  创建 idx_notes_pinned 索引失败:', e.message);
    }

    // ===== 4. 下载提取码表 =====
    db.exec(`
        CREATE TABLE IF NOT EXISTS download_codes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            code TEXT UNIQUE NOT NULL,
            max_uses INTEGER DEFAULT 1,
            used_count INTEGER DEFAULT 0,
            note_id INTEGER DEFAULT NULL,
            created_at DATETIME DEFAULT (datetime('now')),
            expires_at DATETIME DEFAULT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_download_codes_code ON download_codes(code);
    `);

    // ===== 5. IP 汇总统计表 =====
    db.exec(`
        CREATE TABLE IF NOT EXISTS ip_stats (
            ip TEXT PRIMARY KEY,
            visit_count INTEGER DEFAULT 0,
            total_bytes INTEGER DEFAULT 0,
            preview_count INTEGER DEFAULT 0,
            preview_bytes INTEGER DEFAULT 0,
            download_count INTEGER DEFAULT 0,
            download_bytes INTEGER DEFAULT 0,
            first_seen DATETIME DEFAULT (datetime('now')),
            last_seen DATETIME DEFAULT (datetime('now')),
            last_path TEXT,
            last_user_agent TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_ip_stats_last_seen ON ip_stats(last_seen);
        CREATE INDEX IF NOT EXISTS idx_ip_stats_total_bytes ON ip_stats(total_bytes);
        CREATE INDEX IF NOT EXISTS idx_ip_stats_visit_count ON ip_stats(visit_count);
    `);

    // ===== 6. 访问明细表 =====
    db.exec(`
        CREATE TABLE IF NOT EXISTS visit_log (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ip TEXT NOT NULL,
            path TEXT NOT NULL,
            visited_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_visit_log_visited_at ON visit_log(visited_at);
        CREATE INDEX IF NOT EXISTS idx_visit_log_ip ON visit_log(ip);
    `);

    // ===== 7. 人机验证事件表（通过 / 未通过）=====
    db.exec(`
        CREATE TABLE IF NOT EXISTS turnstile_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ip TEXT NOT NULL,
            action TEXT NOT NULL,
            result TEXT NOT NULL,          -- pass | fail | blocked
            path TEXT,
            reason TEXT,
            user_agent TEXT,
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_ts_events_created ON turnstile_events(created_at);
        CREATE INDEX IF NOT EXISTS idx_ts_events_ip ON turnstile_events(ip);
        CREATE INDEX IF NOT EXISTS idx_ts_events_result ON turnstile_events(result);
    `);

    // 清理超过 90 天的验证事件
    try {
        const cutoff = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString();
        db.prepare('DELETE FROM turnstile_events WHERE created_at < ?').run(cutoff);
    } catch (e) { /* ignore */ }

    // ===== 8. 清理超过 90 天的访问明细 =====
    try {
        const cutoff = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString();
        const result = db.prepare('DELETE FROM visit_log WHERE visited_at < ?').run(cutoff);
        if (result.changes > 0) {
            console.log(`🧹 清理了 ${result.changes} 条超期访问明细`);
        }
    } catch (e) {
        console.error('清理 visit_log 失败:', e.message);
    }

    console.log('✅ 数据库表结构初始化完成');
}

module.exports = { initDatabase };